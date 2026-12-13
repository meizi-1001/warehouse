// Package twin_warehouse 提供库区静态几何快照接口，供数字孪生体首次装载三维场景。
package twin_warehouse

import (
	"net/http"

	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"

	"github.com/gin-gonic/gin"
)

// Handler 返回默认跨的库区静态几何（跨/库位/行车/机组/料口/默认材料规格）。
//
// 该接口只读业务库，不改任何表；孪生体端按返回的毫米坐标建场景，
// 因此「换库区/换跨」不需要改前端代码。
func Handler(c *gin.Context) {
	logger := log.GetAPI()

	warehouse, err := core.Warehouse(c.Request.Context(), nil)
	if err != nil {
		logger.Error().Err(err).Msg("孪生库区几何加载失败")
		c.JSON(http.StatusInternalServerError, gin.H{"message": err.Error()})
		return
	}
	c.JSON(http.StatusOK, warehouse)
}
