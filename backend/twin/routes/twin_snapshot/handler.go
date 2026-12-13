// Package twin_snapshot 提供数字孪生体的单帧快照接口（轮询模式）。
//
// 与 twin_stream（SSE 推送）返回同一个帧结构，前端可二选一：
// 网络受限或需要严格节拍控制时用轮询，正常演示用 SSE 更省资源。
package twin_snapshot

import (
	"net/http"

	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"
	"eplature/pkg/validation"

	"github.com/gin-gonic/gin"
)

// Handler 返回一帧现场遥测（行车位姿/材料位置/KPI/传感器物理量/告警/事件）。
func Handler(c *gin.Context) {
	logger := log.GetAPI()

	var reqBody RequestBody
	// 允许空 body（前端只关心默认跨时直接 POST {}）
	if c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&reqBody); err != nil {
			c.JSON(http.StatusUnprocessableEntity, validation.GetFieldMessageError(reqBody, err))
			return
		}
	}

	frame, err := core.Snapshot(c.Request.Context(), reqBody.BayID)
	if err != nil {
		logger.Error().Err(err).Msg("孪生快照生成失败")
		c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
		return
	}
	c.JSON(http.StatusOK, frame)
}
