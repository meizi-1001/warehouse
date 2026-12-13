// Package core 是数字孪生网关的共享内核。
//
// 职责：把 WMS 的「静态库区几何」（跨/库位/行车/机组/料口）与「现场实时状态」
// （PLC 内存标签 + 指令进度）组装成孪生体可直接消费的两类数据：
//
//	Warehouse  —— 库区静态快照（进页面时拉一次）
//	Frame      —— 遥测帧（高频推送，含位姿、材料、KPI、传感器物理量与告警）
//
// 另外提供三块与比赛评分点直接相关的模型能力：
//
//	多物理量耦合推算（sensors.go）：由运动学量反推载荷/振动/电流/温度/能耗/健康度
//	传感器滑窗统计（sensors.go）：接收外部真实传感器上报，做降噪与异常门限判断
//	设计迭代优化预测（optimize.go）：给定参数与工况样本，预测节拍/能耗/吞吐
//
// 该包只读业务库 + 读 PLC 内存标签，不写任何业务表，因此对既有系统零侵入。
package core

import "time"

// ===== 库区静态快照 =====

// WarehouseDTO 库区静态几何，供孪生体一次性装载三维场景。
type WarehouseDTO struct {
	Name      string          `json:"name"`      // 库区名称
	Type      string          `json:"type"`      // 库区类型：slab/coil/custom
	Bay       *BayDTO         `json:"bay"`       // 主跨（当前取 monitor_display_order 最小的一跨）
	Structure StructureDTO    `json:"structure"` // 结构尺寸（三维表现用）
	Cranes    []CraneGeoDTO   `json:"cranes"`    // 行车
	Slots     []SlotGeoDTO    `json:"slots"`     // 库位
	Machines  []MachineGeoDTO `json:"machines"`  // 机组/加工位
	Ports     []PortGeoDTO    `json:"ports"`     // 料口
	Slab      SlabDefaultDTO  `json:"slab"`      // 板坯默认规格（缺省材料尺寸兜底）
	Generated string          `json:"generated"` // 生成时间（RFC3339），便于前端判断缓存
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

// StructureDTO 三维表现用结构尺寸（毫米）。
type StructureDTO struct {
	RailZ       int `json:"railZ"`       // 大车轨道 / 主梁高度
	GirderWidth int `json:"girderWidth"` // 主梁宽度
	LegWidth    int `json:"legWidth"`    // 支腿宽度
}

// CraneGeoDTO 行车的静态几何与初始位姿。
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

// MachineGeoDTO 机组（加工位）几何。
type MachineGeoDTO struct {
	Code string `json:"code"`
	Name string `json:"name"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
}

// PortGeoDTO 料口几何。Kind 取 inlet / outlet。
type PortGeoDTO struct {
	Code string `json:"code"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
}

// SlabDefaultDTO 材料默认规格（warehouse.json 未指定时兜底）。
type SlabDefaultDTO struct {
	Width     int `json:"width"`
	Length    int `json:"length"`
	Thickness int `json:"thickness"`
	Weight    int `json:"weight"`
}

// ===== 遥测帧 =====

// FrameDTO 一帧现场遥测。结构刻意与前端演示的 Mock 数据源保持一致，
// 使前端「仿真引擎 / 真实后端」两种数据源可以无缝切换。
type FrameDTO struct {
	TS        int64              `json:"ts"`        // 服务器时间（Unix 毫秒），供前端做时钟对齐与延时计算
	SimNow    int64              `json:"simNow"`    // 仿真时钟（毫秒，当前等于 ts，预留时间加速）
	Seq       uint64             `json:"seq"`       // 帧序号，前端据此判断丢帧
	DTSim     float64            `json:"dtSim"`     // 与上一帧的仿真步长（秒）
	Source    string             `json:"source"`    // 数据源标识
	Cranes    []CraneStateDTO    `json:"cranes"`    // 行车实时状态
	Materials []MaterialStateDTO `json:"materials"` // 材料实时状态
	Orders    []OrderStateDTO    `json:"orders"`    // 在执行的指令
	KPI       KPIDTO             `json:"kpi"`       // 运行 KPI
	Sensors   []SensorDTO        `json:"sensors"`   // 传感器物理量（车队汇总）
	Alerts    []AlertDTO         `json:"alerts"`    // 告警
	Events    []EventDTO         `json:"events"`    // 本次新增事件（步骤切换/告警等）
	Link      LinkDTO            `json:"link"`      // 通信链路质量（5G/工业以太网）
}

// CraneStateDTO 单部行车的实时状态（位姿取自 PLC 内存标签）。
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
	Sensors      *SensorDTO     `json:"sensors"` // 由 PLC 标签推算的多物理量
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
	Moves       int     `json:"moves"`       // 已完成搬运次数
	AvgCycleSec float64 `json:"avgCycleSec"` // 平均节拍（秒）
	Pending     int     `json:"pending"`     // 待执行/执行中指令数
	Utilization float64 `json:"utilization"` // 行车利用率（%）
	Stock       int     `json:"stock"`       // 在库材料数
	Throughput  float64 `json:"throughput"`  // 折算吞吐（t/h）
	EnergyKwh   float64 `json:"energyKwh"`   // 车队累计能耗（kWh）
	Health      float64 `json:"health"`      // 车队平均健康度（%）
}

// SensorDTO 多物理量读数。
type SensorDTO struct {
	CraneCode   string  `json:"craneCode"`
	LoadT       float64 `json:"loadT"`       // 载荷（t）
	Vibration   float64 `json:"vibration"`   // 振动 RMS（mm/s）
	Temperature float64 `json:"temperature"` // 电机温度（℃）
	Current     float64 `json:"current"`     // 三相电流（A）
	PowerKw     float64 `json:"powerKw"`     // 电功率（kW）
	EnergyKwh   float64 `json:"energyKwh"`   // 累计能耗（kWh）
	Health      float64 `json:"health"`      // 健康度（%）
	Tilt        float64 `json:"tilt"`        // 吊具偏载（°）
	Speed       float64 `json:"speed"`       // 合速度（m/s）
	Quality     string  `json:"quality"`     // 数据质量：good/stale（由传感器上报新鲜度决定）
}

// AlertDTO 告警。
type AlertDTO struct {
	Key   string `json:"key"`
	Level string `json:"level"` // info/warn/danger
	Text  string `json:"text"`
	TS    int64  `json:"ts"`
	Crane string `json:"crane"`
}

// EventDTO 事件（步骤切换、指令完成等）。
type EventDTO struct {
	TS    int64  `json:"ts"`
	Level string `json:"level"`
	Text  string `json:"text"`
}

// LinkDTO 通信链路质量。真实 5G 专网下由网关侧探针（RTT/抖动/丢包）上报，
// 当前实现用服务端帧间隔抖动估算，作为演示与对比基线。
type LinkDTO struct {
	Latency float64 `json:"latency"`
	Jitter  float64 `json:"jitter"`
	Loss    float64 `json:"loss"`
	RSSI    int     `json:"rssi"`
}

// 8 步吊运状态机名称（与 internal/ccs/runner 常量顺序一致）。
var stepNames = []string{
	"空钩到起吊位",
	"空钩下降",
	"夹紧",
	"重钩上升",
	"重钩到落位",
	"重钩下降",
	"松开",
	"空钩起升",
}

// StepName 返回步骤中文名，越界返回「待命」。
func StepName(step int) string {
	if step < 0 || step >= len(stepNames) {
		return "待命"
	}
	return stepNames[step]
}

// nowMillis 当前 Unix 毫秒。
func nowMillis() int64 { return time.Now().UnixMilli() }
