package core

import (
	"context"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"eplature/internal/ccs/plc"
	bayDB "eplature/internal/db/bay"
	craneDB "eplature/internal/db/crane"
	locationDB "eplature/internal/db/location"
	materialDB "eplature/internal/db/material"
	orderDB "eplature/internal/db/order"
	"eplature/pkg/database"

	"gorm.io/gorm"
)

// 单跨内的库位分类常量（与 internal/db/location 的枚举保持一致）。
var (
	slotCategories   = []string{"库内"}
	machineCategory  = "机组加工位"
	machineCategory2 = "机组"
	portCategories   = []string{"上料口", "下料口", "双料口"}
)

// Warehouse 组装库区静态几何快照。bayID 为空时取默认跨（is_monitor_default 优先，
// 其次 monitor_display_order 最小）。
func Warehouse(ctx context.Context, bayID *uint) (*WarehouseDTO, error) {
	db, err := database.GetDB()
	if err != nil {
		return nil, err
	}
	conn := db.WithContext(ctx)

	bay, err := pickBay(conn, bayID)
	if err != nil {
		return nil, err
	}

	cranes, err := craneDB.FindAll(conn)
	if err != nil {
		return nil, fmt.Errorf("加载行车失败: %w", err)
	}
	locs, err := locationDB.FindByBayID(conn, bay.ID)
	if err != nil {
		return nil, fmt.Errorf("加载库位失败: %w", err)
	}
	var mats []materialDB.Material
	if err := conn.Limit(2000).Find(&mats).Error; err != nil {
		return nil, fmt.Errorf("加载材料失败: %w", err)
	}

	out := &WarehouseDTO{
		Name: bay.Name,
		Type: "slab",
		Bay: &BayDTO{
			Code:   bay.Code,
			Name:   bay.Name,
			XStart: derefInt(bay.XStart),
			XEnd:   derefInt(bay.XEnd),
			YStart: derefInt(bay.YStart),
			YEnd:   derefInt(bay.YEnd),
		},
		// 结构尺寸取行车安全距离与跨宽估算，三维表现足够；真实项目可由 warehouse.json 扩展字段覆盖
		Structure: StructureDTO{RailZ: 14000, GirderWidth: 900, LegWidth: 700},
		Slab:      slabDefaults(mats),
		Generated: time.Now().Format(time.RFC3339),
	}

	sort.Slice(cranes, func(i, j int) bool { return cranes[i].Sequence < cranes[j].Sequence })
	for i := range cranes {
		c := &cranes[i]
		if c.BayID != bay.ID {
			continue
		}
		out.Cranes = append(out.Cranes, CraneGeoDTO{
			Code:         c.Code,
			Sequence:     c.Sequence,
			SafeDistance: c.SafeDistance,
			InitialX:     derefInt(c.InitialX),
			InitialY:     derefInt(c.InitialY),
		})
	}

	for i := range locs {
		l := &locs[i]
		switch {
		case contains(slotCategories, l.Category.String()):
			out.Slots = append(out.Slots, SlotGeoDTO{Code: l.Code, X: derefInt(l.XStart), Y: derefInt(l.YStart), Z: derefInt(l.ZStart)})
		case l.Category.String() == machineCategory || l.Category.String() == machineCategory2:
			out.Machines = append(out.Machines, MachineGeoDTO{Code: l.Code, Name: l.Code, X: derefInt(l.XStart), Y: derefInt(l.YStart)})
		case contains(portCategories, l.Category.String()):
			kind := "inlet"
			if l.Category.String() == "下料口" {
				kind = "outlet"
			}
			out.Ports = append(out.Ports, PortGeoDTO{Code: l.Code, Name: l.Code, Kind: kind, X: derefInt(l.XStart), Y: derefInt(l.YStart)})
		}
	}
	return out, nil
}

// Snapshot 组装一帧现场遥测（单次轮询入口）。
func Snapshot(ctx context.Context, bayID *uint) (*FrameDTO, error) {
	return SnapshotForClient(ctx, bayID, nil)
}

// SnapshotForClient 按指定客户端游标组装一帧遥测；cursor 为空时回退到轮询游标。
func SnapshotForClient(ctx context.Context, bayID *uint, cursor *StreamCursor) (*FrameDTO, error) {
	ensureRuntime()

	db, err := database.GetDB()
	if err != nil {
		return nil, err
	}
	conn := db.WithContext(ctx)
	bay, err := pickBay(conn, bayID)
	if err != nil {
		return nil, err
	}

	cranes, err := craneDB.FindAll(conn)
	if err != nil {
		return nil, fmt.Errorf("加载行车失败: %w", err)
	}
	sort.Slice(cranes, func(i, j int) bool { return cranes[i].Sequence < cranes[j].Sequence })

	store := plc.GetMemStore()
	mats, err := loadMaterials(conn)
	if err != nil {
		return nil, err
	}
	locByMaterial := make(map[uint]*locationDB.Location)
	for i := range mats.locations {
		l := &mats.locations[i]
		if l.MaterialID != nil {
			locByMaterial[*l.MaterialID] = l
		}
	}
	locByID := make(map[uint]*locationDB.Location)
	for i := range mats.locations {
		l := &mats.locations[i]
		locByID[l.ID] = l
	}

	var seq uint64
	var dtSim float64
	var events []EventDTO
	if cursor != nil {
		seq, dtSim, events = cursor.NextFrameMeta()
	} else {
		seq, dtSim, events = rt.pollFrameMeta()
	}

	frame := &FrameDTO{
		TS:      nowMillis(),
		SimNow:  nowMillis(),
		Seq:     seq,
		DTSim:   dtSim,
		Source:  "wms",
		KPI:     KPIDTO{},
		Link:    rt.linkSnapshot(),
		Alerts:  rt.alertsSnapshot(),
		Events:  events,
		Sensors: make([]SensorDTO, 0, len(cranes)),
	}

	busy := 0
	for i := range cranes {
		c := &cranes[i]
		if c.BayID != bay.ID {
			continue
		}
		tags := store.GetAll(c.Code)
		state := CraneStateDTO{
			Code:         c.Code,
			Sequence:     c.Sequence,
			SafeDistance: c.SafeDistance,
			X:            parseTagInt(tags[plc.SuffixXAct]),
			Y:            parseTagInt(tags[plc.SuffixYAct]),
			Z:            parseTagInt(tags[plc.SuffixZAct]),
			VX:           parseTagInt(tags[plc.SuffixXSpeed]),
			VY:           parseTagInt(tags[plc.SuffixYSpeed]),
			VZ:           parseTagInt(tags[plc.SuffixZSpeed]),
			Opening:      parseTagInt(tags[plc.SuffixOpening]),
			Rotation:     parseTagInt(tags[plc.SuffixRotation]),
			Loaded:       tags[plc.SuffixLoaded] == "true",
			Auto:         tags[plc.SuffixAuto] == "true",
			Ready:        tags[plc.SuffixReady] == "true",
			RequestOrder: tags[plc.SuffixRequestOrder] == "true",
			StepName:     "待命",
		}

		// 载荷重量：载货时材料挂在行车虚拟库位 CRANE-<行车号> 上
		loadWeight := 0
		if vloc, err := locationDB.FindByCraneVirtualCode(conn, c.Code); err == nil && vloc.MaterialID != nil {
			if m, err := materialDB.FindByID(conn, *vloc.MaterialID); err == nil && m.Weight != nil {
				loadWeight = *m.Weight
			}
		}
		state.LoadWeight = loadWeight

		// 当前指令进度
		if c.CurrentOrderID != nil {
			if o, err := orderDB.FindByID(conn, *c.CurrentOrderID); err == nil {
				busy++
				step := -1
				if o.CurrentStep != nil {
					step = *o.CurrentStep
				}
				state.Step = &step
				state.StepName = StepName(step)
				brief := &OrderBriefDTO{
					ID:       o.ID,
					TypeName: rt.orderTypeName(o.OrderTypeID),
					Step:     step,
					StepName: StepName(step),
				}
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
					if m, err := materialDB.FindByID(conn, *o.MaterialID); err == nil {
						brief.MaterialCode = m.Code
					}
				}
				state.Order = brief
			}
		}

		if s, ok := rt.sensorOf(c.Code); ok {
			state.Sensors = &s
			frame.Sensors = append(frame.Sensors, s)
			frame.KPI.EnergyKwh += s.EnergyKwh
			frame.KPI.Health += s.Health
		}
		frame.Cranes = append(frame.Cranes, state)
	}

	// 材料实时位置
	for i := range mats.materials {
		m := &mats.materials[i]
		dto := MaterialStateDTO{
			ID:         m.ID,
			Code:       m.Code,
			Status:     m.Status.String(),
			SteelGrade: derefString(m.SteelGrade),
			Weight:     derefInt(m.Weight),
			Width:      derefInt(m.Width),
			Length:     derefInt(m.Length),
			Thickness:  derefInt(m.Thickness),
		}
		if loc, ok := locByMaterial[m.ID]; ok {
			dto.LocationCode = loc.Code
			dto.X = derefInt(loc.XStart)
			dto.Y = derefInt(loc.YStart)
			dto.Z = derefInt(loc.ZStart)
			if loc.Category == locationDB.LocationCategoryCrane {
				dto.OnCrane = true
				// 吊运中的材料位置跟随行车吊具
				if code, found := craneCodeFromVirtual(loc.Code); found {
					for j := range frame.Cranes {
						if frame.Cranes[j].Code == code {
							dto.X = frame.Cranes[j].X
							dto.Y = frame.Cranes[j].Y
							dto.Z = frame.Cranes[j].Z
							break
						}
					}
				}
			}
		}
		frame.Materials = append(frame.Materials, dto)
	}

	// 在执行的指令
	var active []orderDB.Order
	if err := conn.Where("order_status IN ?", []string{
		orderDB.OrderStatusPending.String(), orderDB.OrderStatusInProgress.String(),
	}).Order("order_priority DESC, created_at ASC").Limit(20).Find(&active).Error; err == nil {
		for i := range active {
			o := &active[i]
			dto := OrderStateDTO{
				ID:       o.ID,
				TypeName: rt.orderTypeName(o.OrderTypeID),
				Status:   o.OrderStatus.String(),
				Priority: o.OrderPriority,
			}
			if o.CraneID != nil {
				if c, ok := craneCodeByID(cranes, *o.CraneID); ok {
					dto.CraneCode = c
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

	// KPI
	kpi, err := buildKPI(conn, len(frame.Cranes), busy)
	if err != nil {
		return nil, err
	}
	kpi.EnergyKwh = math.Round(frame.KPI.EnergyKwh*1000) / 1000
	if n := len(frame.Cranes); n > 0 {
		kpi.Health = math.Round(frame.KPI.Health/float64(n)*10) / 10
	}
	frame.KPI = kpi
	return frame, nil
}

// ===== 内部工具 =====

type materialsBundle struct {
	materials []materialDB.Material
	locations []locationDB.Location
}

// loadMaterials 一次性加载材料与其库位映射（材料量在仿真规模下可控）。
func loadMaterials(conn *gorm.DB) (*materialsBundle, error) {
	var mats []materialDB.Material
	if err := conn.Limit(2000).Find(&mats).Error; err != nil {
		return nil, fmt.Errorf("加载材料失败: %w", err)
	}
	var locs []locationDB.Location
	if err := conn.Limit(4000).Find(&locs).Error; err != nil {
		return nil, fmt.Errorf("加载库位失败: %w", err)
	}
	return &materialsBundle{materials: mats, locations: locs}, nil
}

// pickBay 选择要展示的跨。
func pickBay(conn *gorm.DB, bayID *uint) (*bayDB.Bay, error) {
	if bayID != nil {
		b, err := bayDB.FindByID(conn, *bayID)
		if err != nil {
			return nil, fmt.Errorf("跨不存在: %w", err)
		}
		return b, nil
	}
	bays, err := bayDB.FindAll(conn)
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

// buildKPI 汇总运行 KPI：完成数、平均节拍、待执行、利用率、库存与吞吐。
func buildKPI(conn *gorm.DB, craneCount, busy int) (KPIDTO, error) {
	kpi := KPIDTO{}
	var completed int64
	if err := conn.Model(&orderDB.Order{}).Where("order_status = ?", orderDB.OrderStatusCompleted.String()).
		Count(&completed).Error; err != nil {
		return kpi, fmt.Errorf("统计完成指令失败: %w", err)
	}
	kpi.Moves = int(completed)

	// 平均节拍：已完成指令的 started_at → ended_at
	var avgMs *float64
	if err := conn.Model(&orderDB.Order{}).
		Select("AVG((ended_at - started_at))").
		Where("order_status = ? AND started_at IS NOT NULL AND ended_at IS NOT NULL", orderDB.OrderStatusCompleted.String()).
		Scan(&avgMs).Error; err != nil {
		return kpi, fmt.Errorf("统计平均节拍失败: %w", err)
	}
	if avgMs != nil {
		kpi.AvgCycleSec = math.Round(*avgMs/1000*10) / 10
	}

	var pending int64
	if err := conn.Model(&orderDB.Order{}).
		Where("order_status IN ?", []string{orderDB.OrderStatusPending.String(), orderDB.OrderStatusInProgress.String()}).
		Count(&pending).Error; err == nil {
		kpi.Pending = int(pending)
	}

	var stock int64
	if err := conn.Model(&materialDB.Material{}).Where("status = ?", materialDB.MaterialStatusInStock.String()).
		Count(&stock).Error; err == nil {
		kpi.Stock = int(stock)
	}

	if craneCount > 0 {
		kpi.Utilization = math.Round(float64(busy)/float64(craneCount)*1000) / 10
	}
	if kpi.AvgCycleSec > 0 {
		kpi.Throughput = math.Round((3600/kpi.AvgCycleSec)*18.349*float64(craneCount)*(kpi.Utilization/100)*10) / 10
	}
	return kpi, nil
}

func contains(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}

func derefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}

func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

func craneCodeByID(cranes []craneDB.Crane, id uint) (string, bool) {
	for i := range cranes {
		if cranes[i].ID == id {
			return cranes[i].Code, true
		}
	}
	return "", false
}

// craneCodeFromVirtual 从虚拟库位号 CRANE-<行车号> 解析出行车号。
func craneCodeFromVirtual(locationCode string) (string, bool) {
	const prefix = "CRANE-"
	if len(locationCode) <= len(prefix) || locationCode[:len(prefix)] != prefix {
		return "", false
	}
	return locationCode[len(prefix):], true
}

// slabDefaults 从既有材料反推默认板坯规格，供前端渲染缺省尺寸。
func slabDefaults(mats []materialDB.Material) SlabDefaultDTO {
	out := SlabDefaultDTO{Width: 1250, Length: 8500, Thickness: 220, Weight: 18349}
	for i := range mats {
		m := &mats[i]
		if m.Width != nil && m.Length != nil && m.Thickness != nil {
			out.Width = *m.Width
			out.Length = *m.Length
			out.Thickness = *m.Thickness
			if m.Weight != nil {
				out.Weight = *m.Weight
			}
			return out
		}
	}
	return out
}

// parseTagInt 解析 PLC 字符串标签为整数。
func parseTagInt(s string) int {
	if s == "" {
		return 0
	}
	var n int
	if _, err := fmt.Sscanf(s, "%d", &n); err == nil {
		return n
	}
	var f float64
	if _, err := fmt.Sscanf(s, "%g", &f); err == nil {
		return int(f)
	}
	return 0
}

// MeasuredAvgCycleSec 现场实测平均节拍（秒）：已完成指令的 started_at → ended_at 均值。
// 无完成记录时返回 0。孪生体用它评估「解析模型预测」与现场的偏差，作为模型标定依据。
func MeasuredAvgCycleSec(ctx context.Context) float64 {
	db, err := database.GetDB()
	if err != nil {
		return 0
	}
	var avgMs *float64
	if err := db.WithContext(ctx).Model(&orderDB.Order{}).
		Select("AVG((ended_at - started_at))").
		Where("order_status = ? AND started_at IS NOT NULL AND ended_at IS NOT NULL", orderDB.OrderStatusCompleted.String()).
		Scan(&avgMs).Error; err != nil || avgMs == nil {
		return 0
	}
	return math.Round(*avgMs/1000*10) / 10
}

// stateMu 保护运行时状态（事件队列 / 传感器快照 / 链路质量）。
var stateMu sync.Mutex
