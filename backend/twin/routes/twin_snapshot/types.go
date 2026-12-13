package twin_snapshot

// RequestBody 查询孪生快照请求体。BayID 为空时取默认跨。
type RequestBody struct {
	BayID *uint `json:"bayId"`
}
