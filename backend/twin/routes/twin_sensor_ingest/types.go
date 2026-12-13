package twin_sensor_ingest

import "eplature/internal/api/features/twin/core"

// RequestBody 传感器数据上报请求体（支持一次批量上报多个物理量）。
type RequestBody struct {
	CraneCode string         `json:"craneCode" binding:"required"` // 设备号（行车号），如 1-1
	Source    string         `json:"source"`                       // 上报来源：gateway-01 / web-serial / mqtt-bridge
	Readings  []core.Reading `json:"readings" binding:"required"`  // 读数数组
}
