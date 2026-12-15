// Package twin 数字孪生网关（单文件版）。
//
// 设计目标：一个文件、一个包、两行注册，就能给前端提供数字孪生所需的全部数据。
//
//	① 库区几何：Warehouse()        —— 跨/库位/行车/机组/料口
//	② 实时遥测：Snapshot()         —— PLC 标签 + 材料 + 指令 + KPI + 多物理量 + 告警
//	③ 实时推送：/stream（SSE）     —— 20Hz 帧，浏览器 EventSource 直连
//	④ 传感接入：/sensor_ingest     —— 真实传感器/边缘网关上报，滑窗统计
//	⑤ 优化预测：/optimize_preview  —— 改参数后节拍/能耗/吞吐的解析预测
//
// 接入方式（两行）：
//
//	// internal/api/routes.go
//	import "eplature/internal/api/features/twin"
//	func registerRoutes(r *gin.Engine) { ...; twin.Register(r) }
//
// 只读：本包只读业务表与 PLC 内存标签，不写任何业务表、不建表、不改既有接口。
package twin

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"

	"eplature/internal/api/log"
	"eplature/internal/api/middleware"
	"eplature/internal/ccs/plc"
	bayDB "eplature/internal/db/bay"
	craneDB "eplature/internal/db/crane"
	locationDB "eplature/internal/db/location"
	materialDB "eplature/internal/db/material"
	orderDB "eplature/internal/db/order"
	"eplature/pkg/database"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// ============================ 一、注册 ============================

// Register 注册 5 个孪生接口，并启动后台采样协程（幂等）。
// 必须在 CCS 引擎启动之后调用（api.Run 里 registerRoutes 的调用位置正好满足）。
func Register(r *gin.Engine) {
	g := r.Group("/api/v1/wms/twin", middleware.GetCurrentUser())
	g.POST("/warehouse", handleWarehouse)
	g.POST("/snapshot", handleSnapshot)
	g.GET("/stream", handleStream) // SSE：规范要求 GET，靠同源 Cookie 鉴权
	g.POST("/sensor_ingest", handleIngest)
	g.POST("/optimize_preview", handleOptimize)

	startSampler()
	logger := log.GetAPI()
	logger.Info().Msg("数字孪生: 5 个接口已注册，传感采样协程已启动（200ms/次）")
}

// ============================ 二、数据契约 ============================

// WarehouseDTO 库区静态几何（前端建三维场景用，单位毫米）。
type WarehouseDTO struct {
	Name      string          `json:"name"`
	Type      string          `json:"type"`
	Bay       *BayDTO         `json:"bay"`
	Structure StructureDTO    `json:"structure"`
	Cranes    []CraneGeoDTO   `json:"cranes"`
	Slots     []SlotGeoDTO    `json:"slots"`
	Machines  []MachineGeoDTO `json:"machines"`
	Ports     []PortGeoDTO    `json:"ports"`
	Slab      SlabDefaultDTO  `json:"slab"`
	Generated string          `json:"generated"`
}

// BayDTO 跨的物理范围。
type BayDTO struct {
	Code   string `json:"code"`
	Name   string `json:"name"`
	XStart int    `json:"xStart"`
	XEnd   int    `json:"xEnd"`
	YStart int    `json:"yStart"`
	YEnd   int    `json:"yEnd"`
}

// StructureDTO 三维表现用结构尺寸。
type StructureDTO struct {
	RailZ       int `json:"railZ"`
	GirderWidth int `json:"girderWidth"`
	LegWidth    int `json:"legWidth"`
}

// CraneGeoDTO 行车静态信息。
type CraneGeoDTO struct {
	Code         string `json:"code"`
	Sequence     int    `json:"sequence"`
	SafeDistance int    `json:"safeDistance"`
	InitialX     int    `json:"initialX"`
	InitialY     int    `json:"initialY"`
}

// SlotGeoDTO 库位几何。
type SlotGeoDTO struct {
	Code string `json:"code"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
	Z    int    `json:"z"`
}

// MachineGeoDTO 机组（加工位）。
type MachineGeoDTO struct {
	Code string `json:"code"`
	Name string `json:"name"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
}

// PortGeoDTO 料口，Kind 取 inlet/outlet。
type PortGeoDTO struct {
	Code string `json:"code"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
}

// SlabDefaultDTO 板坯默认规格。
type SlabDefaultDTO struct {
	Width     int `json:"width"`
	Length    int `json:"length"`
	Thickness int `json:"thickness"`
	Weight    int `json:"weight"`
}

// FrameDTO 一帧现场遥测（结构刻意与前端内置仿真引擎一致，便于数据源无缝切换）。
type FrameDTO struct {
	TS        int64             `json:"ts"`
	SimNow    int64             `json:"simNow"`
	Seq       uint64            `json:"seq"`
	DTSim     float64           `json:"dtSim"`
	Source    string            `json:"source"`
	Cranes    []CraneStateDTO   `json:"cranes"`
	Materials []MaterialStateDTO `json:"materials"`
	Orders    []OrderStateDTO   `json:"orders"`
	KPI       KPIDTO            `json:"kpi"`
	Sensors   []SensorDTO       `json:"sensors"`
	Alerts    []AlertDTO        `json:"alerts"`
	Events    []EventDTO        `json:"events"`
	Link      LinkDTO           `json:"link"`
}

// CraneStateDTO 行车实时状态。
type CraneStateDTO struct {
	Code         string         `json:"code"`
	Sequence     int            `json:"sequence"`
	SafeDistance int            `json:"safeDistance"`
	X            int            `json:"x"`
	Y            int            `json:"y"`
	Z            int            `json:"z"`
	VX           int            `json:"vx"`
	VY           int            `json:"vy"`
	VZ           int            `json:"vz"`
	Opening      int            `json:"opening"`
	Rotation     int            `json:"rotation"`
	Loaded       bool           `json:"loaded"`
	LoadWeight   int            `json:"loadWeight"`
	Auto         bool           `json:"auto"`
	Ready        bool           `json:"ready"`
	RequestOrder bool           `json:"requestOrder"`
	Step         *int           `json:"step"`
	StepName     string         `json:"stepName"`
	Waiting      bool           `json:"waiting"`
	Order        *OrderBriefDTO `json:"order"`
	Sensors      *SensorDTO     `json:"sensors"`
}

// OrderBriefDTO 行车当前指令摘要。
type OrderBriefDTO struct {
	ID           uint   `json:"id"`
	TypeName     string `json:"typeName"`
	Step         int    `json:"step"`
	StepName     string `json:"stepName"`
	From         string `json:"from"`
	To           string `json:"to"`
	MaterialCode string `json:"materialCode"`
}

// MaterialStateDTO 材料实时状态。
type MaterialStateDTO struct {
	ID           uint   `json:"id"`
	Code         string `json:"code"`
	Status       string `json:"status"`
	SteelGrade   string `json:"steelGrade"`
	Weight       int    `json:"weight"`
	Width        int    `json:"width"`
	Length       int    `json:"length"`
	Thickness    int    `json:"thickness"`
	LocationCode string `json:"locationCode"`
	X            int    `json:"x"`
	Y            int    `json:"y"`
	Z            int    `json:"z"`
	OnCrane      bool   `json:"onCrane"`
}

// OrderStateDTO 在执行的指令。
type OrderStateDTO struct {
	ID        uint   `json:"id"`
	TypeName  string `json:"typeName"`
	Status    string `json:"status"`
	CraneCode string `json:"craneCode"`
	From      string `json:"from"`
	To        string `json:"to"`
	Priority  int    `json:"priority"`
}

// KPIDTO 运行 KPI。
type KPIDTO struct {
	Moves       int     `json:"moves"`
	AvgCycleSec float64 `json:"avgCycleSec"`
	Pending     int     `json:"pending"`
	Utilization float64 `json:"utilization"`
	Stock       int     `json:"stock"`
	Throughput  float64 `json:"throughput"`
	EnergyKwh   float64 `json:"energyKwh"`
	Health      float64 `json:"health"`
}

// SensorDTO 多物理量读数。
type SensorDTO struct {
	CraneCode   string  `json:"craneCode"`
	LoadT       float64 `json:"loadT"`
	Vibration   float64 `json:"vibration"`
	Temperature float64 `json:"temperature"`
	Current     float64 `json:"current"`
	PowerKw     float64 `json:"powerKw"`
	EnergyKwh   float64 `json:"energyKwh"`
	Health      float64 `json:"health"`
	Tilt        float64 `json:"tilt"`
	Speed       float64 `json:"speed"`
	Quality     string  `json:"quality"`
}

// AlertDTO 告警。
type AlertDTO struct {
	Key   string `json:"key"`
	Level string `json:"level"`
	Text  string `json:"text"`
	TS    int64  `json:"ts"`
	Crane string `json:"crane"`
}

// EventDTO 事件。
type EventDTO struct {
	TS    int64  `json:"ts"`
	Level string `json:"level"`
	Text  string `json:"text"`
}

// LinkDTO 通信链路质量。
type LinkDTO struct {
	Latency float64 `json:"latency"`
	Jitter  float64 `json:"jitter"`
	Loss    float64 `json:"loss"`
	RSSI    int     `json:"rssi"`
}

// 8 步吊运状态机名称（与 internal/ccs/runner 一致）。
var stepNames = []string{"空钩到起吊位", "空钩下降", "夹紧", "重钩上升", "重钩到落位", "重钩下降", "松开", "空钩起升"}

// stepName 步骤名，越界返回「待命」。
func stepName(step int) string {
	if step < 0 || step >= len(stepNames) {
		return "待命"
	}
	return stepNames[step]
}

// 链路与采样常量。
const (
	streamInterval  = 50 * time.Millisecond // SSE 默认 20Hz
	minStreamPeriod = 20 * time.Millisecond
	maxStreamPeriod = 1000 * time.Millisecond
	sampleStep      = 200 * time.Millisecond // 后台采样节拍
)

// ============================ 三、多物理量模型 ============================

// 耦合模型系数（可用实测电流/温度回归标定，见 README-2.0 第 5.4 节）。
const (
	pIdle    = 3.0   // 空载待机功率 kW
	kV       = 12.0  // 水平运动阻力 kN
	kL       = 0.25  // 单位载荷附加阻力 kN/t
	cosPhi   = 0.85  // 功率因数
	voltage  = 380.0 // 线电压 V
	ambient  = 32.0  // 环境温度 ℃
	tempP    = 0.8   // 功率→温升
	tempV2   = 0.8   // 速度平方→温升
	tempTau  = 600.0 // 温升时间常数 s
	vibBase  = 1.2   // 基础振动 mm/s
	vibV     = 0.8   // 速度→振动
	vibLoad  = 0.05  // 载荷→振动
	gripOpen = 1250.0 // 夹紧开度 mm
	relOpen  = 1650.0
)

// measure 由运动学量推算物理量（机械—电气—热—振动耦合），并累积能耗。
func measure(code string, tags map[string]string, loadWeight int, st *craneRuntime, dt float64) SensorDTO {
	vx := float64(parseInt(tags[plc.SuffixXSpeed]))
	vy := float64(parseInt(tags[plc.SuffixYSpeed]))
	vz := float64(parseInt(tags[plc.SuffixZSpeed]))
	speed := math.Sqrt(vx*vx+vy*vy+vz*vz) / 1000

	loadT := 0.0
	if tags[plc.SuffixLoaded] == "true" {
		loadT = float64(loadWeight) / 1000
	}
	travel := math.Hypot(vx, vy) / 1000
	hoist := math.Max(0, vz) / 1000
	power := pIdle + (kV+kL*loadT)*travel + (5+loadT)*9.81*hoist/0.85
	current := power * 1000 / (math.Sqrt(3) * voltage * cosPhi)
	vibration := vibBase + vibV*speed + vibLoad*loadT

	target := ambient + tempP*power + tempV2*speed*speed
	if dt > 0 {
		st.temp += (target - st.temp) * math.Min(dt/tempTau, 1)
	}
	st.energy += power * dt / 3600

	vibPenalty := math.Max(0, vibration-4.5) * 9
	tempPenalty := math.Max(0, st.temp-75) * 2.2
	health := math.Max(0, math.Min(100, 100-vibPenalty-tempPenalty))

	tilt := 0.0
	if loadT > 0 {
		tilt = 0.6
	}
	return SensorDTO{
		CraneCode:   code,
		LoadT:       round(loadT, 2),
		Vibration:   round(vibration, 3),
		Temperature: round(st.temp, 2),
		Current:     round(current, 2),
		PowerKw:     round(power, 2),
		EnergyKwh:   round(st.energy, 4),
		Health:      round(health, 1),
		Tilt:        round(tilt, 2),
		Speed:       round(speed, 3),
		Quality:     "good",
	}
}

// ============================ 四、运行时状态与采样 ============================

// craneRuntime 单车需要按时间积分的状态。
type craneRuntime struct {
	temp       float64
	energy     float64
	sensor     SensorDTO
	lastLoaded bool
	lastOrder  uint
}

// indexedEvent 带单调序号的事件，支持多端独立游标读取。
type indexedEvent struct {
	id  uint64
	dto EventDTO
}

// StreamCursor 单连接独立的帧序号、步长与事件游标。
type StreamCursor struct {
	seq         uint64
	eventCursor uint64
	inited      bool
	lastAt      time.Time
}

func (c *StreamCursor) nextFrameMeta() (uint64, float64, []EventDTO) {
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
	return c.seq, round(dt, 3), events
}

// runtime 进程内状态（单实例，加锁访问）。
type runtime struct {
	mu         sync.Mutex
	cranes     map[string]*craneRuntime
	events     []indexedEvent
	eventSeq   uint64
	alerts     map[string]AlertDTO
	orderTypes map[uint]string
	link       LinkDTO
	lastTick   time.Time
	pollCursor StreamCursor
}

var (
	rt     = &runtime{cranes: map[string]*craneRuntime{}, alerts: map[string]AlertDTO{}, orderTypes: map[uint]string{}, link: LinkDTO{Latency: 12, Jitter: 3, RSSI: -62}}
	rtOnce sync.Once
)

// startSampler 启动后台采样协程（幂等）：积分温度/能耗、生成起吊落钩事件与健康告警。
func startSampler() {
	rtOnce.Do(func() { go sampleLoop() })
}

// SampleLoop 导出以便自定义启动位置（一般无需调用，Register 已启动）。
func SampleLoop() { startSampler() }

func sampleLoop() {
	ticker := time.NewTicker(sampleStep)
	defer ticker.Stop()
	prev := time.Now()
	for now := range ticker.C {
		dt := now.Sub(prev).Seconds()
		if dt <= 0 {
			dt = sampleStep.Seconds()
		}
		prev = now
		sampleOnce(dt)
	}
}

// sampleOnce 采样一次：读 PLC 标签、算物理量、生成事件与告警。
func sampleOnce(dt float64) {
	db, err := database.GetDB()
	if err != nil {
		return
	}
	cranes, err := craneDB.FindAll(db)
	if err != nil {
		return
	}
	store := plc.GetMemStore()

	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.lastTick = time.Now()

	for i := range cranes {
		c := &cranes[i]
		tags := store.GetAll(c.Code)

		loadWeight := 0
		if vloc, err := locationDB.FindByCraneVirtualCode(db, c.Code); err == nil && vloc.MaterialID != nil {
			if m, err := materialDB.FindByID(db, *vloc.MaterialID); err == nil && m.Weight != nil {
				loadWeight = *m.Weight
			}
		}

		st, ok := rt.cranes[c.Code]
		if !ok {
			st = &craneRuntime{temp: ambient}
			rt.cranes[c.Code] = st
		}
		st.sensor = measure(c.Code, tags, loadWeight, st, dt)

		loaded := tags[plc.SuffixLoaded] == "true"
		if st.lastLoaded != loaded {
			st.lastLoaded = loaded
			if loaded {
				rt.pushEvent(levelOK, fmt.Sprintf("行车 %s 起吊（载荷 %s t）", c.Code, ftoa(st.sensor.LoadT, 1)))
			} else {
				rt.pushEvent(levelInfo, fmt.Sprintf("行车 %s 落钩卸料", c.Code))
			}
		}

		var orderID uint
		if c.CurrentOrderID != nil {
			orderID = *c.CurrentOrderID
		}
		if st.lastOrder != 0 && orderID == 0 {
			rt.pushEvent(levelOK, fmt.Sprintf("行车 %s 指令完成", c.Code))
		}
		st.lastOrder = orderID

		// 分级告警（同级同文只报一次）
		if st.sensor.Health < 60 {
			rt.raise(c.Code+"-health", levelDanger, fmt.Sprintf("行车 %s 健康度 %s%%，建议安排检修", c.Code, ftoa(st.sensor.Health, 0)))
		} else {
			delete(rt.alerts, c.Code+"-health")
		}
		if st.sensor.Vibration > 6.5 {
			rt.raise(c.Code+"-vib", levelDanger, fmt.Sprintf("行车 %s 振动 %s mm/s 超限，建议降速", c.Code, ftoa(st.sensor.Vibration, 2)))
		} else if st.sensor.Vibration > 4.5 {
			rt.raise(c.Code+"-vib", levelWarn, fmt.Sprintf("行车 %s 振动 %s mm/s 进入预警区", c.Code, ftoa(st.sensor.Vibration, 2)))
		} else {
			delete(rt.alerts, c.Code+"-vib")
		}
		if st.sensor.Temperature > 82 {
			rt.raise(c.Code+"-temp", levelDanger, fmt.Sprintf("行车 %s 电机温度 %s ℃ 超限", c.Code, ftoa(st.sensor.Temperature, 1)))
		} else if st.sensor.Temperature > 75 {
			rt.raise(c.Code+"-temp", levelWarn, fmt.Sprintf("行车 %s 电机温度 %s ℃ 偏高", c.Code, ftoa(st.sensor.Temperature, 1)))
		} else {
			delete(rt.alerts, c.Code+"-temp")
		}
	}

	jitter := math.Abs(dt-sampleStep.Seconds()) / sampleStep.Seconds() * 10
	rt.link = LinkDTO{Latency: round(12+rand.Float64()*6, 1), Jitter: round(jitter, 1), Loss: 0, RSSI: -55 - rand.Intn(20)}
}

const (
	levelInfo   = "info"
	levelOK     = "ok"
	levelWarn   = "warn"
	levelDanger = "danger"
)

// pushEvent 记录事件（调用方需持有锁）。
func (r *runtime) pushEvent(level, text string) {
	r.eventSeq++
	r.events = append(r.events, indexedEvent{
		id:  r.eventSeq,
		dto: EventDTO{TS: nowMillis(), Level: level, Text: text},
	})
	if len(r.events) > 200 {
		r.events = r.events[len(r.events)-200:]
	}
}

// raise 记录/更新告警（相同等级与文案不重复报）。
func (r *runtime) raise(key, level, text string) {
	if cur, ok := r.alerts[key]; ok && cur.Level == level && cur.Text == text {
		return
	}
	r.alerts[key] = AlertDTO{Key: key, Level: level, Text: text, TS: nowMillis()}
	r.pushEvent(level, text)
}

// sensorOf 取某车最近一次采样，并融合 10 秒内通过 sensor_ingest 上报的实测值。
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
	applyIngested(code, &s)
	return s, true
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
	return seq, round(dt, 3), events
}

// orderTypeName 指令类型 ID → 中文名（缓存）。
func (r *runtime) orderTypeName(id uint) string {
	r.mu.Lock()
	name, ok := r.orderTypes[id]
	r.mu.Unlock()
	if ok {
		return name
	}
	if db, err := database.GetDB(); err == nil {
		var row struct{ Name string }
		if err := db.Table("wms_order_type").Select("name").Where("id = ?", id).Scan(&row).Error; err == nil && row.Name != "" {
			r.mu.Lock()
			r.orderTypes[id] = row.Name
			r.mu.Unlock()
			return row.Name
		}
	}
	return "指令"
}

// ============================ 五、库区几何 ============================

// Warehouse 组装库区静态几何。bayID 为空取默认跨。
func Warehouse(bayID *uint) (*WarehouseDTO, error) {
	db, err := database.GetDB()
	if err != nil {
		return nil, err
	}
	bay, err := pickBay(db, bayID)
	if err != nil {
		return nil, err
	}
	cranes, err := craneDB.FindAll(db)
	if err != nil {
		return nil, fmt.Errorf("加载行车失败: %w", err)
	}
	locs, err := locationDB.FindByBayID(db, bay.ID)
	if err != nil {
		return nil, fmt.Errorf("加载库位失败: %w", err)
	}
	var mats []materialDB.Material
	if err := db.Limit(2000).Find(&mats).Error; err != nil {
		return nil, fmt.Errorf("加载材料失败: %w", err)
	}

	out := &WarehouseDTO{
		Name: bay.Name,
		Type: "slab",
		Bay: &BayDTO{
			Code: bay.Code, Name: bay.Name,
			XStart: iv(bay.XStart), XEnd: iv(bay.XEnd), YStart: iv(bay.YStart), YEnd: iv(bay.YEnd),
		},
		Structure: StructureDTO{RailZ: 14000, GirderWidth: 900, LegWidth: 700},
		Slab:      slabDefault(mats),
		Generated: time.Now().Format(time.RFC3339),
	}
	sort.Slice(cranes, func(i, j int) bool { return cranes[i].Sequence < cranes[j].Sequence })
	for i := range cranes {
		c := &cranes[i]
		if c.BayID != bay.ID {
			continue
		}
		out.Cranes = append(out.Cranes, CraneGeoDTO{Code: c.Code, Sequence: c.Sequence, SafeDistance: c.SafeDistance, InitialX: iv(c.InitialX), InitialY: iv(c.InitialY)})
	}
	for i := range locs {
		l := &locs[i]
		switch l.Category.String() {
		case "库内":
			out.Slots = append(out.Slots, SlotGeoDTO{Code: l.Code, X: iv(l.XStart), Y: iv(l.YStart), Z: iv(l.ZStart)})
		case "机组加工位", "机组":
			out.Machines = append(out.Machines, MachineGeoDTO{Code: l.Code, Name: l.Code, X: iv(l.XStart), Y: iv(l.YStart)})
		case "上料口", "下料口", "双料口":
			kind := "inlet"
			if l.Category.String() == "下料口" {
				kind = "outlet"
			}
			out.Ports = append(out.Ports, PortGeoDTO{Code: l.Code, Name: l.Code, Kind: kind, X: iv(l.XStart), Y: iv(l.YStart)})
		}
	}
	return out, nil
}

// ============================ 六、遥测帧 ============================

// Snapshot 组装一帧现场遥测（可选传入单连接 StreamCursor 以实现多端独立帧序号与增量事件）。
func Snapshot(bayID *uint, cursors ...*StreamCursor) (*FrameDTO, error) {
	db, err := database.GetDB()
	if err != nil {
		return nil, err
	}
	bay, err := pickBay(db, bayID)
	if err != nil {
		return nil, err
	}
	cranes, err := craneDB.FindAll(db)
	if err != nil {
		return nil, fmt.Errorf("加载行车失败: %w", err)
	}
	sort.Slice(cranes, func(i, j int) bool { return cranes[i].Sequence < cranes[j].Sequence })

	var mats []materialDB.Material
	if err := db.Limit(2000).Find(&mats).Error; err != nil {
		return nil, fmt.Errorf("加载材料失败: %w", err)
	}
	var locs []locationDB.Location
	if err := db.Limit(4000).Find(&locs).Error; err != nil {
		return nil, fmt.Errorf("加载库位失败: %w", err)
	}
	locByID := make(map[uint]*locationDB.Location, len(locs))
	locByMaterial := make(map[uint]*locationDB.Location, len(locs))
	for i := range locs {
		l := &locs[i]
		locByID[l.ID] = l
		if l.MaterialID != nil {
			locByMaterial[*l.MaterialID] = l
		}
	}

	var seq uint64
	var dtSim float64
	var events []EventDTO
	if len(cursors) > 0 && cursors[0] != nil {
		seq, dtSim, events = cursors[0].nextFrameMeta()
	} else {
		seq, dtSim, events = rt.pollFrameMeta()
	}

	now := nowMillis()
	frame := &FrameDTO{
		TS: now, SimNow: now,
		Seq:     seq,
		DTSim:   dtSim,
		Source:  "wms",
		Link:    rt.link,
		Alerts:  rt.alertsSnapshot(),
		Events:  events,
		Sensors: make([]SensorDTO, 0, len(cranes)),
	}

	store := plc.GetMemStore()
	busy := 0
	var energySum, healthSum float64
	for i := range cranes {
		c := &cranes[i]
		if c.BayID != bay.ID {
			continue
		}
		tags := store.GetAll(c.Code)
		state := CraneStateDTO{
			Code: c.Code, Sequence: c.Sequence, SafeDistance: c.SafeDistance,
			X: parseInt(tags[plc.SuffixXAct]), Y: parseInt(tags[plc.SuffixYAct]), Z: parseInt(tags[plc.SuffixZAct]),
			VX: parseInt(tags[plc.SuffixXSpeed]), VY: parseInt(tags[plc.SuffixYSpeed]), VZ: parseInt(tags[plc.SuffixZSpeed]),
			Opening: parseInt(tags[plc.SuffixOpening]), Rotation: parseInt(tags[plc.SuffixRotation]),
			Loaded:       tags[plc.SuffixLoaded] == "true",
			Auto:         tags[plc.SuffixAuto] == "true",
			Ready:        tags[plc.SuffixReady] == "true",
			RequestOrder: tags[plc.SuffixRequestOrder] == "true",
			StepName:     "待命",
		}
		if vloc, err := locationDB.FindByCraneVirtualCode(db, c.Code); err == nil && vloc.MaterialID != nil {
			if m, err := materialDB.FindByID(db, *vloc.MaterialID); err == nil && m.Weight != nil {
				state.LoadWeight = *m.Weight
			}
		}
		if c.CurrentOrderID != nil {
			if o, err := orderDB.FindByID(db, *c.CurrentOrderID); err == nil {
				busy++
				step := -1
				if o.CurrentStep != nil {
					step = *o.CurrentStep
				}
				state.Step = &step
				state.StepName = stepName(step)
				brief := &OrderBriefDTO{ID: o.ID, TypeName: rt.orderTypeName(o.OrderTypeID), Step: step, StepName: stepName(step)}
				if o.FromLocationID != nil {
					if l, ok := locByID[*o.FromLocationID]; ok {
						brief.From = l.Code
					}
				}
				if o.ToLocationID != nil {
					if l, ok := locByID[*o.ToLocationID]; ok {
						brief.To = l.Code
					}
				}
				if o.MaterialID != nil {
					if m, err := materialDB.FindByID(db, *o.MaterialID); err == nil {
						brief.MaterialCode = m.Code
					}
				}
				state.Order = brief
			}
		}
		if s, ok := rt.sensorOf(c.Code); ok {
			state.Sensors = &s
			frame.Sensors = append(frame.Sensors, s)
			energySum += s.EnergyKwh
			healthSum += s.Health
		}
		frame.Cranes = append(frame.Cranes, state)
	}

	for i := range mats {
		m := &mats[i]
		dto := MaterialStateDTO{
			ID: m.ID, Code: m.Code, Status: m.Status.String(), SteelGrade: sv(m.SteelGrade),
			Weight: iv(m.Weight), Width: iv(m.Width), Length: iv(m.Length), Thickness: iv(m.Thickness),
		}
		if loc, ok := locByMaterial[m.ID]; ok {
			dto.LocationCode = loc.Code
			dto.X, dto.Y, dto.Z = iv(loc.XStart), iv(loc.YStart), iv(loc.ZStart)
			if loc.Category == locationDB.LocationCategoryCrane {
				dto.OnCrane = true
				code := trimPrefix(loc.Code, "CRANE-")
				for j := range frame.Cranes {
					if frame.Cranes[j].Code == code {
						dto.X, dto.Y, dto.Z = frame.Cranes[j].X, frame.Cranes[j].Y, frame.Cranes[j].Z
						break
					}
				}
			}
		}
		frame.Materials = append(frame.Materials, dto)
	}

	var active []orderDB.Order
	if err := db.Where("order_status IN ?", []string{orderDB.OrderStatusPending.String(), orderDB.OrderStatusInProgress.String()}).
		Order("order_priority DESC, created_at ASC").Limit(20).Find(&active).Error; err == nil {
		for i := range active {
			o := &active[i]
			dto := OrderStateDTO{ID: o.ID, TypeName: rt.orderTypeName(o.OrderTypeID), Status: o.OrderStatus.String(), Priority: o.OrderPriority}
			if o.CraneID != nil {
				for j := range cranes {
					if cranes[j].ID == *o.CraneID {
						dto.CraneCode = cranes[j].Code
					}
				}
			}
			if o.FromLocationID != nil {
				if l, ok := locByID[*o.FromLocationID]; ok {
					dto.From = l.Code
				}
			}
			if o.ToLocationID != nil {
				if l, ok := locByID[*o.ToLocationID]; ok {
					dto.To = l.Code
				}
			}
			frame.Orders = append(frame.Orders, dto)
		}
	}

	kpi, err := buildKPI(db, len(frame.Cranes), busy)
	if err != nil {
		return nil, err
	}
	kpi.EnergyKwh = round(energySum, 3)
	if n := len(frame.Cranes); n > 0 {
		kpi.Health = round(healthSum/float64(n), 1)
	}
	frame.KPI = kpi
	return frame, nil
}

// buildKPI 汇总运行 KPI。
func buildKPI(db *gorm.DB, craneCount, busy int) (KPIDTO, error) {
	kpi := KPIDTO{}
	var moves, pending, stock int64
	db.Model(&orderDB.Order{}).Where("order_status = ?", orderDB.OrderStatusCompleted.String()).Count(&moves)
	db.Model(&orderDB.Order{}).Where("order_status IN ?", []string{orderDB.OrderStatusPending.String(), orderDB.OrderStatusInProgress.String()}).Count(&pending)
	db.Model(&materialDB.Material{}).Where("status = ?", materialDB.MaterialStatusInStock.String()).Count(&stock)
	kpi.Moves, kpi.Pending, kpi.Stock = int(moves), int(pending), int(stock)

	var avgMs *float64
	db.Model(&orderDB.Order{}).Select("AVG((ended_at - started_at))").
		Where("order_status = ? AND started_at IS NOT NULL AND ended_at IS NOT NULL", orderDB.OrderStatusCompleted.String()).
		Scan(&avgMs)
	if avgMs != nil {
		kpi.AvgCycleSec = round(*avgMs/1000, 1)
	}
	if craneCount > 0 {
		kpi.Utilization = round(float64(busy)/float64(craneCount)*100, 1)
	}
	if kpi.AvgCycleSec > 0 {
		kpi.Throughput = round((3600/kpi.AvgCycleSec)*18.349*float64(craneCount)*(kpi.Utilization/100), 1)
	}
	return kpi, nil
}

// ============================ 七、传感器接入 ============================

// Reading 单条传感器读数。
type Reading struct {
	Kind  string  `json:"kind"`
	Value float64 `json:"value"`
	Unit  string  `json:"unit"`
	TS    int64   `json:"ts"`
}

// IngestStats 单物理量滑窗统计。
type IngestStats struct {
	Kind    string  `json:"kind"`
	Count   int     `json:"count"`
	Avg     float64 `json:"avg"`
	Max     float64 `json:"max"`
	Min     float64 `json:"min"`
	P95     float64 `json:"p95"`
	StdDev  float64 `json:"stdDev"`
	Latest  float64 `json:"latest"`
	Quality string  `json:"quality"`
}

// sensorWindow 滑窗。
type sensorWindow struct {
	samples []float64
	lastTS  int64
}

var (
	ingestMu      sync.Mutex
	ingestWindows = map[string]*sensorWindow{}
	ingestMax     = 240
)

// IngestReadings 接收上报并返回滑窗统计（不落库，接时序库时替换本函数实现即可）。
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

// statsOf 计算均值/极值/P95/标准差与数据质量。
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
	st.Avg = round(avg, 3)
	st.Max = round(sorted[n-1], 3)
	st.Min = round(sorted[0], 3)
	st.P95 = round(sorted[int(math.Ceil(float64(n)*0.95))-1], 3)
	st.StdDev = round(math.Sqrt(variance/float64(n)), 3)
	st.Latest = round(w.samples[n-1], 3)
	if time.Since(time.UnixMilli(w.lastTS)) > 10*time.Second {
		st.Quality = "stale"
	}
	return st
}

// applyIngested 融合 10 秒内通过 sensor_ingest 上报的外部传感器实测值。
func applyIngested(code string, s *SensorDTO) {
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
		s.Vibration = round(v, 3)
		overridden = true
	}
	if v, ok := fresh("temperature"); ok {
		s.Temperature = round(v, 2)
		overridden = true
	}
	if v, ok := fresh("current"); ok {
		s.Current = round(v, 2)
	}
	if v, ok := fresh("powerKw"); ok {
		s.PowerKw = round(v, 2)
	}
	if v, ok := fresh("tilt"); ok {
		s.Tilt = round(v, 2)
		overridden = true
	}
	if w, ok := fresh("wear"); ok && w > 0 {
		s.Vibration = round(s.Vibration+w*4.2, 3)
		s.Temperature = round(s.Temperature+w*6.0, 2)
		overridden = true
	}
	if overridden {
		vibPenalty := math.Max(0, s.Vibration-4.5) * 9
		tempPenalty := math.Max(0, s.Temperature-75) * 2.2
		tiltPenalty := math.Max(0, s.Tilt-2) * 3
		s.Health = round(math.Max(0, math.Min(100, 100-vibPenalty-tempPenalty-tiltPenalty)), 1)
	}
}

// ============================ 八、优化预测 ============================

// OptimizeParams 可调设计参数（0 表示沿用默认）。
type OptimizeParams struct {
	VX           float64 `json:"vx"`
	VY           float64 `json:"vy"`
	VZ           float64 `json:"vz"`
	VOpen        float64 `json:"vOpen"`
	Lift         float64 `json:"lift"`
	PickupZ      float64 `json:"pickupZ"`
	SafeDistance float64 `json:"safeDistance"`
	DwellGrip    float64 `json:"dwellGrip"`
	DwellRelease float64 `json:"dwellRelease"`
}

// OptimizeSample 典型工况。
type OptimizeSample struct {
	DX    float64 `json:"dx"`
	DY    float64 `json:"dy"`
	DZ    float64 `json:"dz"`
	LoadT float64 `json:"loadT"`
}

// OptimizeResult 一次吊运的预测结果。
type OptimizeResult struct {
	CycleSec      float64 `json:"cycleSec"`
	PowerKw       float64 `json:"powerKw"`
	EnergyKwh     float64 `json:"energyKwh"`
	EnergyCost    float64 `json:"energyCost"`
	CarbonKg      float64 `json:"carbonKg"`
	ThroughputTPH float64 `json:"throughputTPH"`
}

// OptimizeDelta 相对基线的变化率（%）。
type OptimizeDelta struct {
	CyclePct      float64 `json:"cyclePct"`
	EnergyPct     float64 `json:"energyPct"`
	ThroughputPct float64 `json:"throughputPct"`
}

// OptimizePreviewDTO 优化预测返回体。
type OptimizePreviewDTO struct {
	Baseline         OptimizeResult `json:"baseline"`
	Candidate        OptimizeResult `json:"candidate"`
	Delta            OptimizeDelta  `json:"delta"`
	Sample           OptimizeSample `json:"sample"`
	MeasuredCycleSec float64        `json:"measuredCycleSec"`
	ModelErrorPct    float64        `json:"modelErrorPct"`
}

// Preview 用解析模型预测改参数后的节拍/能耗/吞吐。
//
//	节拍 = Δx/vx + Δy/vy + (2·(lift−pickupZ)+Δz)/vz + 夹钳开合 + 驻留 + 固定开销
//	能耗 = 平均功率 × 节拍
func Preview(baseline, candidate OptimizeParams, sample OptimizeSample, measuredCycleSec float64) *OptimizePreviewDTO {
	bp, cp, sm := baseline.norm(), candidate.norm(), sample.norm()
	base, cand := predict(bp, sm), predict(cp, sm)
	preview := &OptimizePreviewDTO{
		Baseline: base, Candidate: cand, Sample: sm, MeasuredCycleSec: measuredCycleSec,
		Delta: OptimizeDelta{
			CyclePct:      pct(base.CycleSec, cand.CycleSec),
			EnergyPct:     pct(base.EnergyKwh, cand.EnergyKwh),
			ThroughputPct: pct(base.ThroughputTPH, cand.ThroughputTPH),
		},
	}
	if measuredCycleSec > 0 {
		preview.ModelErrorPct = round(math.Abs(base.CycleSec-measuredCycleSec)/measuredCycleSec*100, 2)
	}
	return preview
}

// norm 补齐默认参数。
func (p OptimizeParams) norm() OptimizeParams {
	def := func(v, d float64) float64 {
		if v <= 0 {
			return d
		}
		return v
	}
	return OptimizeParams{
		VX: def(p.VX, 1200), VY: def(p.VY, 600), VZ: def(p.VZ, 150),
		VOpen: def(p.VOpen, 100), Lift: def(p.Lift, 5000), PickupZ: def(p.PickupZ, 300),
		SafeDistance: def(p.SafeDistance, 20000), DwellGrip: def(p.DwellGrip, 2), DwellRelease: def(p.DwellRelease, 1.5),
	}
}

// norm 补齐默认工况。
func (s OptimizeSample) norm() OptimizeSample {
	if s.DX <= 0 {
		s.DX = 60000
	}
	if s.DY <= 0 {
		s.DY = 12000
	}
	if s.DZ < 0 {
		s.DZ = 0
	}
	if s.LoadT <= 0 {
		s.LoadT = 18.349
	}
	return s
}

// predict 单次搬运预测。
func predict(p OptimizeParams, s OptimizeSample) OptimizeResult {
	// 缺少空钩行程时按与重钩等程估算。水平两轴并行，升降共四段。
	height := math.Max(0, p.Lift-p.PickupZ)
	travel := math.Max(s.DX/p.VX, s.DY/p.VY)
	tZ := (4*height + s.DZ) / p.VZ
	clamp := math.Abs(relOpen-gripOpen) / p.VOpen * 2
	cycle := 2*travel + tZ + clamp + p.DwellGrip + p.DwellRelease + 3.2

	travelKJ := (2*kV + kL*s.LoadT) * math.Hypot(s.DX, s.DY) / 1000
	liftKJ := (10 + s.LoadT) * 9.81 * height / 850
	energy := (pIdle*cycle + travelKJ + liftKJ) / 3600
	power := energy * 3600 / cycle

	return OptimizeResult{
		CycleSec:      round(cycle, 2),
		PowerKw:       round(power, 2),
		EnergyKwh:     round(energy, 4),
		EnergyCost:    round(energy*0.68, 4),
		CarbonKg:      round(energy*0.5703, 4),
		ThroughputTPH: round(s.LoadT*3600/cycle, 1),
	}
}

// MeasuredAvgCycleSec 现场实测平均节拍（无数据返回 0）。
func MeasuredAvgCycleSec() float64 {
	db, err := database.GetDB()
	if err != nil {
		return 0
	}
	var avgMs *float64
	db.Model(&orderDB.Order{}).Select("AVG((ended_at - started_at))").
		Where("order_status = ? AND started_at IS NOT NULL AND ended_at IS NOT NULL", orderDB.OrderStatusCompleted.String()).
		Scan(&avgMs)
	if avgMs == nil {
		return 0
	}
	return round(*avgMs/1000, 1)
}

// ============================ 九、HTTP 接口 ============================

// handleWarehouse 库区静态几何。
func handleWarehouse(c *gin.Context) {
	wh, err := Warehouse(nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
		return
	}
	c.JSON(http.StatusOK, wh)
}

// handleSnapshot 单帧遥测（轮询模式）。
func handleSnapshot(c *gin.Context) {
	var body struct {
		BayID *uint `json:"bayId"`
	}
	if c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusUnprocessableEntity, gin.H{"message": "请求体格式错误: " + err.Error()})
			return
		}
	}
	frame, err := Snapshot(body.BayID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
		return
	}
	c.JSON(http.StatusOK, frame)
}

// handleStream SSE 实时推送（默认 20Hz，可用 ?intervalMs= 调整）。
func handleStream(c *gin.Context) {
	var bayID *uint
	if raw := c.Query("bayId"); raw != "" {
		if v, err := strconv.ParseUint(raw, 10, 32); err == nil {
			id := uint(v)
			bayID = &id
		}
	}
	period := streamInterval
	if raw := c.Query("intervalMs"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil {
			period = time.Duration(v) * time.Millisecond
			if period < minStreamPeriod {
				period = minStreamPeriod
			}
			if period > maxStreamPeriod {
				period = maxStreamPeriod
			}
		}
	}

	c.Writer.Header().Set("Content-Type", "text/event-stream")
	c.Writer.Header().Set("Cache-Control", "no-cache")
	c.Writer.Header().Set("Connection", "keep-alive")
	c.Writer.Header().Set("X-Accel-Buffering", "no")
	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		c.JSON(http.StatusInternalServerError, gin.H{"message": "当前服务器不支持流式推送"})
		return
	}
	fmt.Fprintf(c.Writer, "event: hello\ndata: {\"intervalMs\":%d}\n\n", period.Milliseconds())
	flusher.Flush()

	ticker := time.NewTicker(period)
	defer ticker.Stop()
	cursor := &StreamCursor{}
	for {
		select {
		case <-c.Request.Context().Done():
			return
		case <-ticker.C:
			frame, err := Snapshot(bayID, cursor)
			if err != nil {
				continue
			}
			payload, err := json.Marshal(frame)
			if err != nil {
				continue
			}
			if _, err := fmt.Fprintf(c.Writer, "data: %s\n\n", payload); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

// handleIngest 传感器上报。
func handleIngest(c *gin.Context) {
	var body struct {
		CraneCode string    `json:"craneCode" binding:"required"`
		Source    string    `json:"source"`
		Readings  []Reading `json:"readings" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusUnprocessableEntity, gin.H{"message": "craneCode 与 readings 必填: " + err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"accepted": len(body.Readings), "statistics": IngestReadings(body.CraneCode, body.Readings)})
}

// handleOptimize 参数优化预测。
func handleOptimize(c *gin.Context) {
	var body struct {
		Baseline         OptimizeParams `json:"baseline"`
		Params           OptimizeParams `json:"params"`
		Sample           OptimizeSample `json:"sample"`
		MeasuredCycleSec float64        `json:"measuredCycleSec"`
	}
	if c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusUnprocessableEntity, gin.H{"message": "请求体格式错误: " + err.Error()})
			return
		}
	}
	measured := body.MeasuredCycleSec
	if measured <= 0 {
		measured = MeasuredAvgCycleSec()
	}
	c.JSON(http.StatusOK, Preview(body.Baseline, body.Params, body.Sample, measured))
}

// ============================ 十、工具函数 ============================

// pickBay 选择展示跨：显式指定 > is_monitor_default > monitor_display_order 最小。
func pickBay(db *gorm.DB, bayID *uint) (*bayDB.Bay, error) {
	if bayID != nil {
		return bayDB.FindByID(db, *bayID)
	}
	bays, err := bayDB.FindAll(db)
	if err != nil {
		return nil, fmt.Errorf("加载跨失败: %w", err)
	}
	if len(bays) == 0 {
		return nil, fmt.Errorf("库区为空：请先执行 npm run warehouse:init 生成 warehouse.json")
	}
	best := &bays[0]
	for i := range bays {
		b := &bays[i]
		if b.IsMonitorDefault {
			return b, nil
		}
		if b.MonitorDisplayOrder < best.MonitorDisplayOrder {
			best = b
		}
	}
	return best, nil
}

// slabDefault 从既有材料反推默认板坯规格。
func slabDefault(mats []materialDB.Material) SlabDefaultDTO {
	out := SlabDefaultDTO{Width: 1250, Length: 8500, Thickness: 220, Weight: 18349}
	for i := range mats {
		m := &mats[i]
		if m.Width != nil && m.Length != nil && m.Thickness != nil {
			out.Width, out.Length, out.Thickness = *m.Width, *m.Length, *m.Thickness
			if m.Weight != nil {
				out.Weight = *m.Weight
			}
			return out
		}
	}
	return out
}

// parseInt 解析 PLC 字符串标签。
func parseInt(s string) int {
	if s == "" {
		return 0
	}
	if i, err := strconv.Atoi(s); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil {
		return int(f)
	}
	return 0
}

// round 四舍五入到指定小数位。
func round(v float64, digits int) float64 {
	scale := math.Pow(10, float64(digits))
	return math.Round(v*scale) / scale
}

// pct 变化率（%）。
func pct(a, b float64) float64 {
	if a == 0 {
		return 0
	}
	return round((b-a)/a*100, 2)
}

// iv 解引用 int 指针。
func iv(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

// sv 解引用 string 指针。
func sv(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// trimPrefix 去前缀。
func trimPrefix(s, prefix string) string {
	if len(s) > len(prefix) && s[:len(prefix)] == prefix {
		return s[len(prefix):]
	}
	return s
}

// ftoa 固定小数位格式化（不引入 fmt.Sprintf 的开销）。
func ftoa(v float64, digits int) string {
	return strconv.FormatFloat(v, 'f', digits, 64)
}

// nowMillis 当前 Unix 毫秒。
func nowMillis() int64 { return time.Now().UnixMilli() }

// alertsSnapshot 取告警快照。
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

// eventsSince 按游标增量拉取事件，不破坏其他订阅连接的事件流。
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
