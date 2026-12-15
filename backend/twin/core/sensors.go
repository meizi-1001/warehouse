package core

import (
	"math"
	"math/rand"
	"sort"
	"strconv"
	"sync"
	"time"

	"eplature/internal/ccs/plc"
	craneDB "eplature/internal/db/crane"
	locationDB "eplature/internal/db/location"
	materialDB "eplature/internal/db/material"
	orderTypeDB "eplature/internal/db/order_type"
	"eplature/pkg/database"
)

// ===== 多物理量耦合模型常量（与前端 physics.js 保持一致，可由运行数据标定）=====

const (
	pIdle    = 3.0   // 空载待机功率 kW
	kV       = 12.0  // 水平运动阻力 kN
	kL       = 0.25  // 单位载荷附加阻力 kN/t
	cosPhi   = 0.85  // 功率因数
	voltage  = 380.0 // 线电压 V
	ambient  = 32.0  // 环境温度 ℃
	tempP    = 0.8   // 功率→温升系数
	tempV2   = 0.8   // 速度平方→温升系数
	tempTau  = 600.0 // 温升一阶惯性时间常数 s
	vibBase  = 1.2   // 基础振动 mm/s
	vibV     = 0.8   // 速度→振动系数
	vibLoad  = 0.05  // 载荷→振动系数
	tickStep = 200 * time.Millisecond
)

// craneRuntime 单车运行时状态：温度/能耗需要按时间积分，不能每帧重算。
type craneRuntime struct {
	temp       float64
	energyKwh  float64
	sensor     SensorDTO
	lastStep   int
	hasStep    bool
	lastLoaded bool
	lastOrder  uint
}

// indexedEvent 带单调序号的事件，支持多客户端独立游标增量拉取，避免事件被单端清空。
type indexedEvent struct {
	id  uint64
	dto EventDTO
}

// StreamCursor 单连接独立的帧序号、步长与事件游标（多标签页并发打开 SSE 时互不干扰）。
type StreamCursor struct {
	seq         uint64
	eventCursor uint64
	inited      bool
	lastAt      time.Time
}

// NextFrameMeta 计算当前连接本帧的序号、步长及新增事件。
func (c *StreamCursor) NextFrameMeta() (uint64, float64, []EventDTO) {
	c.seq++
	now := time.Now()
	dt := 0.05
	if !c.lastAt.IsZero() {
		dt = now.Sub(c.lastAt).Seconds()
	}
	c.lastAt = now
	if dt <= 0 || dt > 1 {
		dt = 0.05
	}
	events := rt.eventsSince(&c.eventCursor, !c.inited)
	c.inited = true
	return c.seq, roundTo(dt, 3), events
}

// runtime 孪生网关的进程内状态。单实例、加锁访问。
type runtime struct {
	mu          sync.Mutex
	started     bool
	cranes      map[string]*craneRuntime
	events      []indexedEvent
	eventSeq    uint64
	alerts      map[string]AlertDTO
	orderTypes  map[uint]string
	link        LinkDTO
	lastTick    time.Time
	pollCursor  StreamCursor
}

var rt = &runtime{
	cranes:     make(map[string]*craneRuntime),
	alerts:     make(map[string]AlertDTO),
	orderTypes: make(map[uint]string),
	link:       LinkDTO{Latency: 12, Jitter: 3, Loss: 0, RSSI: -62},
}

var rtOnce sync.Once

// Start 显式启动后台采样协程（由启动任务调用，保证首帧就有传感器数据）。
// 幂等：重复调用只启动一次。
func Start() {
	ensureRuntime()
}

// ensureRuntime 惰性启动后台采样协程：按固定节拍读 PLC 标签、积分温度与能耗、
// 生成步骤切换事件与健康告警。只在首次调用时启动，进程内单例。
func ensureRuntime() {
	rtOnce.Do(func() {
		rt.mu.Lock()
		rt.started = true
		rt.mu.Unlock()
		go rt.loop()
	})
}

// loop 后台采样主循环。
func (r *runtime) loop() {
	ticker := time.NewTicker(tickStep)
	defer ticker.Stop()
	prev := time.Now()
	for now := range ticker.C {
		dt := now.Sub(prev).Seconds()
		if dt <= 0 {
			dt = tickStep.Seconds()
		}
		prev = now
		r.tick(dt)
	}
}

// tick 执行一次现场采样与物理量积分。
func (r *runtime) tick(dt float64) {
	db, err := database.GetDB()
	if err != nil {
		return
	}
	cranes, err := craneDB.FindAll(db)
	if err != nil {
		return
	}
	store := plc.GetMemStore()

	r.mu.Lock()
	defer r.mu.Unlock()
	r.lastTick = time.Now()

	for i := range cranes {
		c := &cranes[i]
		tags := store.GetAll(c.Code)

		// 载荷：行车虚拟库位挂载的材料重量
		loadWeight := 0
		if vloc, err := locationDB.FindByCraneVirtualCode(db, c.Code); err == nil && vloc.MaterialID != nil {
			if m, err := materialDB.FindByID(db, *vloc.MaterialID); err == nil && m.Weight != nil {
				loadWeight = *m.Weight
			}
		}

		st, ok := r.cranes[c.Code]
		if !ok {
			st = &craneRuntime{temp: ambient}
			r.cranes[c.Code] = st
		}
		st.sensor = measure(c.Code, tags, loadWeight, st.temp, &st.energyKwh, dt)
		st.temp = st.sensor.Temperature

		// 起吊 / 落钩事件
		loaded := tags[plc.SuffixLoaded] == "true"
		if st.lastLoaded != loaded {
			st.lastLoaded = loaded
			if loaded {
				r.pushEventLocked("ok", "行车 "+c.Code+" 起吊（载荷 "+formatFloat(st.sensor.LoadT, 1)+" t）")
			} else {
				r.pushEventLocked("info", "行车 "+c.Code+" 落钩卸料")
			}
		}

		// 指令结束事件
		currentOrder := uint(0)
		if c.CurrentOrderID != nil {
			currentOrder = *c.CurrentOrderID
		}
		if st.lastOrder != 0 && currentOrder == 0 {
			r.pushEventLocked("ok", "行车 "+c.Code+" 指令完成")
		}
		st.lastOrder = currentOrder

		// 健康告警（分级去重）
		if st.sensor.Health < 60 {
			r.raiseLocked(c.Code+"-health", "danger", "行车 "+c.Code+" 健康度 "+formatFloat(st.sensor.Health, 0)+"%，建议安排检修")
		} else {
			r.clearLocked(c.Code + "-health")
		}
		if st.sensor.Vibration > 6.5 {
			r.raiseLocked(c.Code+"-vib", "danger", "行车 "+c.Code+" 振动 "+formatFloat(st.sensor.Vibration, 2)+" mm/s 超限，建议降速")
		} else if st.sensor.Vibration > 4.5 {
			r.raiseLocked(c.Code+"-vib", "warn", "行车 "+c.Code+" 振动 "+formatFloat(st.sensor.Vibration, 2)+" mm/s 进入预警区")
		} else {
			r.clearLocked(c.Code + "-vib")
		}
		if st.sensor.Temperature > 82 {
			r.raiseLocked(c.Code+"-temp", "danger", "行车 "+c.Code+" 电机温度 "+formatFloat(st.sensor.Temperature, 1)+" ℃ 超限")
		} else if st.sensor.Temperature > 75 {
			r.raiseLocked(c.Code+"-temp", "warn", "行车 "+c.Code+" 电机温度 "+formatFloat(st.sensor.Temperature, 1)+" ℃ 偏高")
		} else {
			r.clearLocked(c.Code + "-temp")
		}
	}

	// 链路质量：按服务端节拍抖动估算（真实 5G 专网由网关探针上报）
	jitter := math.Abs(dt-tickStep.Seconds()) / tickStep.Seconds() * 10
	r.link = LinkDTO{
		Latency: math.Round((12+rand.Float64()*6)*10) / 10,
		Jitter:  math.Round(jitter*10) / 10,
		Loss:    0,
		RSSI:    -55 - rand.Intn(20),
	}
}

// measure 由运动学量推算多物理量（机械—电气—热—振动耦合）。
func measure(code string, tags map[string]string, loadWeight int, temp float64, energy *float64, dt float64) SensorDTO {
	vx := float64(parseTagInt(tags[plc.SuffixXSpeed]))
	vy := float64(parseTagInt(tags[plc.SuffixYSpeed]))
	vz := float64(parseTagInt(tags[plc.SuffixZSpeed]))
	speed := math.Sqrt(vx*vx+vy*vy+vz*vz) / 1000 // m/s

	loadT := 0.0
	if tags[plc.SuffixLoaded] == "true" {
		loadT = float64(loadWeight) / 1000
	}

	travel := math.Hypot(vx, vy) / 1000
	hoist := math.Max(0, vz) / 1000
	powerKw := pIdle + (kV+kL*loadT)*travel + (5+loadT)*9.81*hoist/0.85
	current := powerKw * 1000 / (math.Sqrt(3) * voltage * cosPhi)
	vibration := vibBase + vibV*speed + vibLoad*loadT

	target := ambient + tempP*powerKw + tempV2*speed*speed
	if dt > 0 {
		temp += (target - temp) * math.Min(dt/tempTau, 1)
	}
	*energy += powerKw * dt / 3600

	vibPenalty := math.Max(0, vibration-4.5) * 9
	tempPenalty := math.Max(0, temp-75) * 2.2
	health := math.Max(0, math.Min(100, 100-vibPenalty-tempPenalty))

	tilt := 0.0
	if loadT > 0 {
		tilt = 0.6
	}
	return SensorDTO{
		CraneCode:   code,
		LoadT:       roundTo(loadT, 2),
		Vibration:   roundTo(vibration, 3),
		Temperature: roundTo(temp, 2),
		Current:     roundTo(current, 2),
		PowerKw:     roundTo(powerKw, 2),
		EnergyKwh:   roundTo(*energy, 4),
		Health:      roundTo(health, 1),
		Tilt:        roundTo(tilt, 2),
		Speed:       roundTo(speed, 3),
		Quality:     "good",
	}
}

// sensorOf 读取某部行车最近一次采样结果，并融合 10 秒内通过 sensor_ingest 上报的实测物理量。
func (r *runtime) sensorOf(code string) (SensorDTO, bool) {
	r.mu.Lock()
	st, ok := r.cranes[code]
	lastTick := r.lastTick
	var s SensorDTO
	if ok {
		s = st.sensor
	}
	r.mu.Unlock()
	if !ok {
		return SensorDTO{}, false
	}
	if lastTick.IsZero() || time.Since(lastTick) > 3*time.Second {
		s.Quality = "stale"
	}
	applyIngestedSensors(code, &s)
	return s, true
}

func (r *runtime) alertsSnapshot() []AlertDTO {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]AlertDTO, 0, len(r.alerts))
	for _, a := range r.alerts {
		out = append(out, a)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}

// eventsSince 按游标增量读取事件，不清空全局环形缓冲区，支持多客户端同时订阅。
func (r *runtime) eventsSince(cursor *uint64, firstPull bool) []EventDTO {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.events) == 0 {
		*cursor = r.eventSeq
		return []EventDTO{}
	}
	if firstPull && *cursor == 0 {
		start := 0
		if len(r.events) > 10 {
			start = len(r.events) - 10
		}
		out := make([]EventDTO, 0, len(r.events)-start)
		for i := start; i < len(r.events); i++ {
			out = append(out, r.events[i].dto)
		}
		*cursor = r.eventSeq
		return out
	}
	out := make([]EventDTO, 0, 4)
	for i := range r.events {
		if r.events[i].id > *cursor {
			out = append(out, r.events[i].dto)
		}
	}
	*cursor = r.eventSeq
	return out
}

func (r *runtime) pollFrameMeta() (uint64, float64, []EventDTO) {
	r.mu.Lock()
	c := &r.pollCursor
	c.seq++
	now := time.Now()
	dt := 0.05
	if !c.lastAt.IsZero() {
		dt = now.Sub(c.lastAt).Seconds()
	}
	c.lastAt = now
	if dt <= 0 || dt > 1 {
		dt = 0.05
	}
	seq := c.seq
	first := !c.inited
	c.inited = true
	cur := c.eventCursor
	r.mu.Unlock()

	events := r.eventsSince(&cur, first)
	r.mu.Lock()
	r.pollCursor.eventCursor = cur
	r.mu.Unlock()
	return seq, roundTo(dt, 3), events
}

func (r *runtime) linkSnapshot() LinkDTO {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.link
}

func (r *runtime) pushEventLocked(level, text string) {
	r.eventSeq++
	r.events = append(r.events, indexedEvent{
		id:  r.eventSeq,
		dto: EventDTO{TS: nowMillis(), Level: level, Text: text},
	})
	if len(r.events) > 200 {
		r.events = r.events[len(r.events)-200:]
	}
}

func (r *runtime) raiseLocked(key, level, text string) {
	cur, ok := r.alerts[key]
	if ok && cur.Level == level && cur.Text == text {
		return
	}
	r.alerts[key] = AlertDTO{Key: key, Level: level, Text: text, TS: nowMillis()}
	r.pushEventLocked(level, text)
}

func (r *runtime) clearLocked(key string) {
	delete(r.alerts, key)
}

// orderTypeName 指令类型 ID → 中文名（结果缓存，避免每帧查库）。
func (r *runtime) orderTypeName(id uint) string {
	r.mu.Lock()
	name, ok := r.orderTypes[id]
	r.mu.Unlock()
	if ok {
		return name
	}
	db, err := database.GetDB()
	if err == nil {
		var t orderTypeDB.OrderType
		if err := db.First(&t, id).Error; err == nil {
			name = t.Name
			r.mu.Lock()
			r.orderTypes[id] = name
			r.mu.Unlock()
			return name
		}
	}
	return "指令"
}

// ===== 传感器数据接入（真实传感器 / 边缘网关上报）=====

// Reading 单条传感器读数。
type Reading struct {
	Kind  string  `json:"kind"`  // 物理量：vibration/temperature/current/load/tilt/humidity...
	Value float64 `json:"value"` // 读数
	Unit  string  `json:"unit"`  // 单位（元数据，不参与计算）
	TS    int64   `json:"ts"`    // 采集时间（Unix 毫秒，缺省按服务端时间）
}

// IngestStats 单物理量的滑窗统计，用于在线降噪与异常门限判断。
type IngestStats struct {
	Kind    string  `json:"kind"`
	Count   int     `json:"count"`
	Avg     float64 `json:"avg"`
	Max     float64 `json:"max"`
	Min     float64 `json:"min"`
	P95     float64 `json:"p95"`
	StdDev  float64 `json:"stdDev"`
	Latest  float64 `json:"latest"`
	Quality string  `json:"quality"` // good/stale
}

// sensorWindow 单物理量滑窗。
type sensorWindow struct {
	samples []float64
	lastTS  int64
}

var (
	ingestMu      sync.Mutex
	ingestWindows = make(map[string]*sensorWindow) // key = craneCode|kind
	ingestMax     = 240
)

// IngestReadings 接收外部传感器上报，写入滑窗并返回统计结果。
// 真实部署时由边缘网关（支持 MQTT/HTTP）批量上报，本接口只做归集与统计，
// 不与 WMS 业务表耦合，因此新增传感器无需改库。
func IngestReadings(craneCode string, readings []Reading) map[string]IngestStats {
	ingestMu.Lock()
	defer ingestMu.Unlock()

	out := make(map[string]IngestStats, len(readings))
	for _, rd := range readings {
		if rd.Kind == "" {
			continue
		}
		key := craneCode + "|" + rd.Kind
		w, ok := ingestWindows[key]
		if !ok {
			w = &sensorWindow{}
			ingestWindows[key] = w
		}
		w.samples = append(w.samples, rd.Value)
		if len(w.samples) > ingestMax {
			w.samples = w.samples[len(w.samples)-ingestMax:]
		}
		w.lastTS = rd.TS
		if w.lastTS == 0 {
			w.lastTS = nowMillis()
		}
		out[rd.Kind] = statsOf(rd.Kind, w)
	}
	return out
}

// statsOf 计算滑窗统计（均值/极值/P95/标准差）。
func statsOf(kind string, w *sensorWindow) IngestStats {
	n := len(w.samples)
	st := IngestStats{Kind: kind, Count: n, Quality: "good"}
	if n == 0 {
		st.Quality = "stale"
		return st
	}
	sorted := make([]float64, n)
	copy(sorted, w.samples)
	sort.Float64s(sorted)

	sum := 0.0
	for _, v := range sorted {
		sum += v
	}
	avg := sum / float64(n)
	variance := 0.0
	for _, v := range sorted {
		variance += (v - avg) * (v - avg)
	}
	st.Avg = roundTo(avg, 3)
	st.Max = roundTo(sorted[n-1], 3)
	st.Min = roundTo(sorted[0], 3)
	st.P95 = roundTo(sorted[int(math.Ceil(float64(n)*0.95))-1], 3)
	st.StdDev = roundTo(math.Sqrt(variance/float64(n)), 3)
	st.Latest = roundTo(w.samples[n-1], 3)
	if time.Since(time.UnixMilli(w.lastTS)) > 10*time.Second {
		st.Quality = "stale"
	}
	return st
}

// applyIngestedSensors 将 10 秒内上报的外部传感器最新值融合进实时遥测帧。
func applyIngestedSensors(code string, s *SensorDTO) {
	ingestMu.Lock()
	defer ingestMu.Unlock()

	fresh := func(kind string) (float64, bool) {
		w, ok := ingestWindows[code+"|"+kind]
		if !ok || len(w.samples) == 0 || time.Since(time.UnixMilli(w.lastTS)) > 10*time.Second {
			return 0, false
		}
		return w.samples[len(w.samples)-1], true
	}

	overridden := false
	if v, ok := fresh("vibration"); ok {
		s.Vibration = roundTo(v, 3)
		overridden = true
	}
	if v, ok := fresh("temperature"); ok {
		s.Temperature = roundTo(v, 2)
		overridden = true
	}
	if v, ok := fresh("current"); ok {
		s.Current = roundTo(v, 2)
	}
	if v, ok := fresh("powerKw"); ok {
		s.PowerKw = roundTo(v, 2)
	}
	if v, ok := fresh("tilt"); ok {
		s.Tilt = roundTo(v, 2)
		overridden = true
	}
	if w, ok := fresh("wear"); ok && w > 0 {
		s.Vibration = roundTo(s.Vibration+w*4.2, 3)
		s.Temperature = roundTo(s.Temperature+w*6.0, 2)
		overridden = true
	}
	if overridden {
		vibPenalty := math.Max(0, s.Vibration-4.5) * 9
		tempPenalty := math.Max(0, s.Temperature-75) * 2.2
		tiltPenalty := math.Max(0, s.Tilt-2) * 3
		s.Health = roundTo(math.Max(0, math.Min(100, 100-vibPenalty-tempPenalty-tiltPenalty)), 1)
	}
}

// roundTo 四舍五入到指定小数位。
func roundTo(v float64, digits int) float64 {
	scale := math.Pow(10, float64(digits))
	return math.Round(v*scale) / scale
}

// formatFloat 固定小数位格式化。
func formatFloat(v float64, digits int) string {
	return strconv.FormatFloat(v, 'f', digits, 64)
}
