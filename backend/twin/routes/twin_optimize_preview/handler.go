// Package twin_optimize_preview 提供「设计迭代优化」预测接口。
//
// 定位：孪生体不只在画面上画设备，还要能回答「改动设计参数后性能会怎么变」。
// 该接口用解析模型（节拍 = 各轴位移/速度 + 夹钳开合 + 驻留 + 固定开销）在毫秒级
// 给出候选参数下的节拍、能耗、碳排与吞吐预测，并回带模型相对实测的偏差，
// 供参赛队答辩时说明「模型—实测—迭代」闭环。
package twin_optimize_preview

import (
	"net/http"

	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"
	"eplature/pkg/validation"

	"github.com/gin-gonic/gin"
)

// Handler 返回基线 / 候选参数的预测对比。
func Handler(c *gin.Context) {
	logger := log.GetAPI()

	var reqBody RequestBody
	if c.Request.ContentLength > 0 {
		if err := c.ShouldBindJSON(&reqBody); err != nil {
			c.JSON(http.StatusUnprocessableEntity, validation.GetFieldMessageError(reqBody, err))
			return
		}
	}

	measured := reqBody.MeasuredCycleSec
	if measured <= 0 {
		measured = core.MeasuredAvgCycleSec(c.Request.Context())
	}

	preview := core.Preview(reqBody.Baseline, reqBody.Params, reqBody.Sample, measured)
	logger.Debug().
		Float64("baselineCycleSec", preview.Baseline.CycleSec).
		Float64("candidateCycleSec", preview.Candidate.CycleSec).
		Float64("modelErrorPct", preview.ModelErrorPct).
		Msg("参数优化预测")

	c.JSON(http.StatusOK, preview)
}
