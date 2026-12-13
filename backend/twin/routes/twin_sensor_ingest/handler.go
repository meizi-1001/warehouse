// Package twin_sensor_ingest 提供传感器数据接入接口（真实传感器 / 边缘网关 → 孪生体）。
//
// 为什么单独一个接口：
//   - 传感器数据（振动、温度、电流、激光测距…）与 WMS 业务表无关，落库会污染业务模型；
//   - 孪生体需要的是「滑窗统计 + 新鲜度」，进程内环形缓冲即可满足演示与边缘侧实时性要求；
//   - 真要大容量长期留存，后续接时序库（InfluxDB/TDengine）时只需替换本包的 stats 实现。
package twin_sensor_ingest

import (
	"net/http"

	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"
	"eplature/pkg/validation"

	"github.com/gin-gonic/gin"
)

// ResponseBody 传感器上报结果（按物理量返回滑窗统计）。
type ResponseBody struct {
	Accepted   int                         `json:"accepted"`   // 实际接收的读数条数
	Statistics map[string]core.IngestStats `json:"statistics"` // 各物理量的滑窗统计
}

// Handler 接收传感器上报并返回滑窗统计（均值/极值/P95/标准差/质量标记）。
func Handler(c *gin.Context) {
	logger := log.GetAPI()

	var reqBody RequestBody
	if err := c.ShouldBindJSON(&reqBody); err != nil {
		c.JSON(http.StatusUnprocessableEntity, validation.GetFieldMessageError(reqBody, err))
		return
	}

	stats := core.IngestReadings(reqBody.CraneCode, reqBody.Readings)
	logger.Debug().
		Str("craneCode", reqBody.CraneCode).
		Str("source", reqBody.Source).
		Int("readings", len(reqBody.Readings)).
		Msg("传感数据接入")

	c.JSON(http.StatusOK, ResponseBody{Accepted: len(reqBody.Readings), Statistics: stats})
}
