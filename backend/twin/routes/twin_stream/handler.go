// Package twin_stream 提供数字孪生体的实时推送接口（Server-Sent Events）。
//
// 设计说明：
//   - 项目 API 约定是「POST + 动作命名」，但 SSE 规范要求 GET，且浏览器 EventSource
//     无法附加自定义请求头，只能依赖同源 Cookie 鉴权；这是本项目里唯一保留的 GET 业务接口，
//     已在 README 2.0 的接口契约中注明。
//   - 推送频率默认 20 Hz（50 ms），可通过 ?intervalMs= 调整（下限 20 ms）。
//   - 客户端断开（浏览器关闭/网络中断）时依靠 request context 自动退出，不残留 goroutine。
package twin_stream

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"

	"github.com/gin-gonic/gin"
)

// 默认与极限推送间隔。
const (
	defaultInterval = 50 * time.Millisecond
	minInterval     = 20 * time.Millisecond
	maxInterval     = 1000 * time.Millisecond
)

// Handler 建立 SSE 长连接，持续推送孪生帧。
func Handler(c *gin.Context) {
	logger := log.GetAPI()

	bayID := parseUintPtr(c.Query("bayId"))
	interval := parseInterval(c.Query("intervalMs"))

	c.Writer.Header().Set("Content-Type", "text/event-stream")
	c.Writer.Header().Set("Cache-Control", "no-cache")
	c.Writer.Header().Set("Connection", "keep-alive")
	c.Writer.Header().Set("X-Accel-Buffering", "no") // 关掉 nginx 缓冲，保证逐帧下发

	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		c.JSON(http.StatusInternalServerError, gin.H{"message": "当前服务器不支持流式推送"})
		return
	}

	// 握手帧：告知前端推送频率，便于前端做插值/超时判定
	fmt.Fprintf(c.Writer, "event: hello\ndata: {\"intervalMs\":%d}\n\n", interval.Milliseconds())
	flusher.Flush()

	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	cursor := &core.StreamCursor{}

	for {
		select {
		case <-c.Request.Context().Done():
			return
		case <-ticker.C:
			frame, err := core.SnapshotForClient(c.Request.Context(), bayID, cursor)
			if err != nil {
				logger.Warn().Err(err).Msg("孪生推送取帧失败")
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

// parseInterval 解析推送间隔参数，越界回落默认值。
func parseInterval(raw string) time.Duration {
	if raw == "" {
		return defaultInterval
	}
	ms, err := strconv.Atoi(raw)
	if err != nil {
		return defaultInterval
	}
	d := time.Duration(ms) * time.Millisecond
	if d < minInterval {
		return minInterval
	}
	if d > maxInterval {
		return maxInterval
	}
	return d
}

// parseUintPtr 解析可选跨 ID，非法或为空返回 nil（表示默认跨）。
func parseUintPtr(raw string) *uint {
	if raw == "" {
		return nil
	}
	v, err := strconv.ParseUint(raw, 10, 32)
	if err != nil {
		return nil
	}
	id := uint(v)
	return &id
}
