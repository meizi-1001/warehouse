// Package tasks 承载数字孪生网关的启动任务。
package tasks

import (
	"eplature/internal/api/features/twin/core"
	"eplature/internal/api/log"
)

// TwinSampler 启动孪生体的后台采样协程：
// 按 200ms 节拍读 PLC 内存标签、积分电机温度与能耗、生成起吊/落钩事件与健康告警。
//
// 必须在 CCS 引擎（行车仿真器）启动之后调用，否则首帧位姿为空。
// 该协程只读标签、不写业务表，不参与任何业务事务。
func TwinSampler() {
	core.Start()
	logger := log.GetAPI()
	logger.Info().Msg("数字孪生: 传感采样协程已启动（200ms/次）")
}
