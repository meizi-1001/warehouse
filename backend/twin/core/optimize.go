package core

import "math"

// 优化模型默认工况与参数（与 CCS 引擎常量一致，可由运行数据回归标定）。
const (
	defVX           = 2000.0 // 大车 X 速度 mm/s
	defVZ           = 1000.0 // 起升 Z 速度 mm/s
	defVOpen        = 400.0  // 夹钳开合速度 mm/s
	defLift         = 5000.0 // 安全起升高度 mm
	defPickupZ      = 300.0  // 抓取贴料高度 mm
	defSafeDistance = 20000.0
	defDwellGrip    = 1.2    // 夹紧驻留 s
	defDwellRelease = 1.0    // 松开驻留 s
	defYV           = 1500.0 // 小车 Y 速度 mm/s（暂无调参项，仅用于节拍预测）
	defDX           = 60000.0
	defDY           = 12000.0
	defDZ           = 5000.0
	defLoadT        = 21.5
	energyPrice     = 0.68   // 元/kWh
	carbonFactor    = 0.5703 // kgCO₂/kWh
)

// OptimizeParams 可调设计参数（缺省 0 表示沿用引擎默认值）。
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

// withDefaults 补齐缺省参数。
func (p OptimizeParams) withDefaults() OptimizeParams {
	out := p
	if out.VX <= 0 {
		out.VX = defVX
	}
	if out.VY <= 0 {
		out.VY = defYV
	}
	if out.VZ <= 0 {
		out.VZ = defVZ
	}
	if out.VOpen <= 0 {
		out.VOpen = defVOpen
	}
	if out.Lift <= 0 {
		out.Lift = defLift
	}
	if out.PickupZ <= 0 {
		out.PickupZ = defPickupZ
	}
	if out.SafeDistance <= 0 {
		out.SafeDistance = defSafeDistance
	}
	if out.DwellGrip <= 0 {
		out.DwellGrip = defDwellGrip
	}
	if out.DwellRelease <= 0 {
		out.DwellRelease = defDwellRelease
	}
	return out
}

// OptimizeSample 典型搬运工况（取最近若干条实绩的平均位移与载荷）。
type OptimizeSample struct {
	DX    float64 `json:"dx"`
	DY    float64 `json:"dy"`
	DZ    float64 `json:"dz"`
	LoadT float64 `json:"loadT"`
}

// withDefaults 补齐缺省工况。
func (s OptimizeSample) withDefaults() OptimizeSample {
	out := s
	if out.DX <= 0 {
		out.DX = defDX
	}
	if out.DY <= 0 {
		out.DY = defDY
	}
	if out.DZ < 0 {
		out.DZ = 0
	}
	if out.DZ == 0 {
		out.DZ = defDZ
	}
	if out.LoadT <= 0 {
		out.LoadT = defLoadT
	}
	return out
}

// OptimizeResult 一次吊运的预测结果。
type OptimizeResult struct {
	CycleSec      float64 `json:"cycleSec"`      // 预测节拍（秒）
	PowerKw       float64 `json:"powerKw"`       // 平均电功率（kW）
	EnergyKwh     float64 `json:"energyKwh"`     // 单次搬运能耗（kWh）
	EnergyCost    float64 `json:"energyCost"`    // 单次搬运电费（元）
	CarbonKg      float64 `json:"carbonKg"`      // 单次搬运碳排（kgCO₂）
	ThroughputTPH float64 `json:"throughputTPH"` // 折算吞吐（t/h）
}

// OptimizeDelta 候选参数相对基线的变化率（%）。
type OptimizeDelta struct {
	CyclePct      float64 `json:"cyclePct"`
	EnergyPct     float64 `json:"energyPct"`
	ThroughputPct float64 `json:"throughputPct"`
}

// OptimizePreviewDTO 优化预测返回体：基线 / 候选 / 变化率。
type OptimizePreviewDTO struct {
	Baseline         OptimizeResult `json:"baseline"`
	Candidate        OptimizeResult `json:"candidate"`
	Delta            OptimizeDelta  `json:"delta"`
	Sample           OptimizeSample `json:"sample"`
	MeasuredCycleSec float64        `json:"measuredCycleSec"` // 现场实测平均节拍（无数据时为 0）
	ModelErrorPct    float64        `json:"modelErrorPct"`    // 模型基线相对实测的偏差（%），用于判断模型是否需标定
}

// Preview 用解析模型预测「改参数后的节拍/能耗/吞吐」，不必重跑仿真。
//
// 节拍模型（8 步状态机的时间累加）：
//
//	t = Δx/vx + Δy/vy + (2·(lift−pickupZ) + Δz)/vz + 夹钳开合时间 + 驻留时间 + 固定开销
//
// 能耗模型：搬运阶段平均功率 × 节拍。系数 kV/kL 需由实测电流回归标定（见 README 2.0 第 5 章）。
func Preview(baseline, candidate OptimizeParams, sample OptimizeSample, measuredCycleSec float64) *OptimizePreviewDTO {
	bp := baseline.withDefaults()
	cp := candidate.withDefaults()
	sm := sample.withDefaults()

	base := predict(bp, sm)
	cand := predict(cp, sm)

	delta := OptimizeDelta{
		CyclePct:      pctChange(base.CycleSec, cand.CycleSec),
		EnergyPct:     pctChange(base.EnergyKwh, cand.EnergyKwh),
		ThroughputPct: pctChange(base.ThroughputTPH, cand.ThroughputTPH),
	}
	modelError := 0.0
	if measuredCycleSec > 0 {
		modelError = roundTo(math.Abs(base.CycleSec-measuredCycleSec)/measuredCycleSec*100, 2)
	}
	return &OptimizePreviewDTO{
		Baseline:         base,
		Candidate:        cand,
		Delta:            delta,
		Sample:           sm,
		MeasuredCycleSec: measuredCycleSec,
		ModelErrorPct:    modelError,
	}
}

// predict 单次搬运的节拍/能耗预测。
func predict(p OptimizeParams, s OptimizeSample) OptimizeResult {
	vx := math.Max(p.VX, 200)
	vy := math.Max(p.VY, 200)
	vz := math.Max(p.VZ, 200)

	tX := s.DX / vx
	tY := s.DY / vy
	tZ := (2*(p.Lift-p.PickupZ) + s.DZ) / vz
	tClamp := math.Abs(releaseOpening-gripOpening) / math.Max(p.VOpen, 50) * 2
	tDwell := p.DwellGrip + p.DwellRelease
	overhead := 3.2 // 定位、信号交互、等待等固定开销

	cycle := tX + tY + tZ + tClamp + tDwell + overhead

	avgSpeed := (s.DX/tX + s.DY/tY + 2*(p.Lift-p.PickupZ)/tZ) / 4 / 1000 // m/s
	power := pIdle + kV*avgSpeed + kL*s.LoadT*0.6
	energy := power * cycle / 3600

	return OptimizeResult{
		CycleSec:      roundTo(cycle, 2),
		PowerKw:       roundTo(power, 2),
		EnergyKwh:     roundTo(energy, 4),
		EnergyCost:    roundTo(energy*energyPrice, 4),
		CarbonKg:      roundTo(energy*carbonFactor, 4),
		ThroughputTPH: roundTo(s.LoadT*3600/cycle, 1),
	}
}

// 夹钳开度常量（mm）。
const (
	gripOpening    = 100.0
	releaseOpening = 2000.0
)

// pctChange 变化率（%）。
func pctChange(a, b float64) float64 {
	if a == 0 {
		return 0
	}
	return roundTo((b-a)/a*100, 2)
}
