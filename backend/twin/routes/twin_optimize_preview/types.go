package twin_optimize_preview

import "eplature/internal/api/features/twin/core"

// RequestBody 参数优化预测请求体。
//
// Baseline 为空时使用引擎默认参数（当前量产配置）；
// Params 为候选参数（前端滑块值）；
// Sample 为工况样本（前端取最近若干次搬运的平均位移与载荷，缺省时用默认工况）。
type RequestBody struct {
	Baseline         core.OptimizeParams `json:"baseline"`
	Params           core.OptimizeParams `json:"params"`
	Sample           core.OptimizeSample `json:"sample"`
	MeasuredCycleSec float64             `json:"measuredCycleSec"` // 现场实测节拍（秒），为 0 时后端自动查询
}
