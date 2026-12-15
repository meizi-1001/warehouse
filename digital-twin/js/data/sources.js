/**
 * 数据源适配层：孪生体只认「帧」这一种数据格式，物理侧是谁并不重要。
 *
 * - MockSource：内置仿真引擎（PLC + CCS 的等价物），零依赖演示，答辩现场断网也能跑；
 * - HttpSource：接入 mini-wms 真实后端（POST /api/v1/wms/twin/*），可选 SSE 推送或轮询降级。
 *
 * 两种源产出同样的 frame 结构，因此 3D 场景 / 面板 / 优化器都不需要区分来源，
 * 这也是「演示原型 → 真实系统」切换成本极低的原因。
 */

export class MockSource {
  constructor(engine, { speed = 8, intervalMs = 100 } = {}) {
    this.engine = engine;
    this.speed = speed;
    this.intervalMs = intervalMs;
    this.timer = null;
    this.kind = 'mock';
  }

  start(onFrame, onStatus) {
    this.stop();
    onStatus?.({ state: 'online', detail: '内置仿真引擎（PLC 内存仿真）' });
    this.timer = setInterval(() => {
      this.engine.tick((this.intervalMs / 1000) * this.speed);
      onFrame(this.engine.frame(Date.now()));
    }, this.intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setSpeed(speed) {
    this.speed = speed;
  }
}

const API = {
  session: '/api/v1/account/auth/session',
  login: '/api/v1/account/auth/login',
  warehouse: '/api/v1/wms/twin/warehouse',
  snapshot: '/api/v1/wms/twin/snapshot',
  stream: '/api/v1/wms/twin/stream',
  sensorIngest: '/api/v1/wms/twin/sensor_ingest',
  optimizePreview: '/api/v1/wms/twin/optimize_preview',
};

export class HttpSource {
  constructor({ base = '', useStream = true, pollMs = 200 } = {}) {
    this.base = base;
    this.useStream = useStream;
    this.pollMs = pollMs;
    this.kind = 'http';
    this.es = null;
    this.pollTimer = null;
    this.loggedIn = false;
  }

  async post(path, body = {}) {
    const res = await fetch(this.base + path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`${res.status} ${res.statusText} ${text.slice(0, 160)}`);
    }
    return res.json().catch(() => ({}));
  }

  /** 探测登录态；未登录则用给定账号密码登录（默认 root/123456，仅演示用）。 */
  async ensureLogin(username = 'root', password = '123456', onStatus) {
    try {
      await this.post(API.session);
      this.loggedIn = true;
      return true;
    } catch {
      onStatus?.({ state: 'connecting', detail: '未登录，尝试登录后端…' });
    }
    try {
      await this.post(API.login, { username, password });
      this.loggedIn = true;
      return true;
    } catch (err) {
      onStatus?.({ state: 'offline', detail: `登录失败：${err.message}` });
      return false;
    }
  }

  /** 接入真实后端：装载库区几何 + 打开遥测通道。 */
  async connect(onWarehouse, onFrame, onStatus) {
    const ok = await this.ensureLogin('root', '123456', onStatus);
    if (!ok) throw new Error('后端未就绪');

    const warehouse = await this.post(API.warehouse, {});
    onWarehouse(warehouse);

    if (this.useStream && window.EventSource) {
      try {
        this.es = new EventSource(`${this.base}${API.stream}?bayId=`);
        this.es.onopen = () => onStatus?.({ state: 'online', detail: 'SSE 实时推送已建立' });
        this.es.onmessage = ev => {
          try {
            onFrame(JSON.parse(ev.data));
          } catch {
            /* 忽略坏帧 */
          }
        };
        this.es.onerror = () => {
          this.es?.close();
          this.es = null;
          onStatus?.({ state: 'warn', detail: 'SSE 断开，已关闭流并降级为轮询' });
          this.startPolling(onFrame, onStatus);
        };
        return;
      } catch {
        /* 继续走轮询 */
      }
    }
    this.startPolling(onFrame, onStatus);
  }

  startPolling(onFrame, onStatus) {
    if (this.pollTimer) return;
    onStatus?.({ state: 'online', detail: `轮询模式（${this.pollMs} ms）` });
    const tick = async () => {
      try {
        const frame = await this.post(API.snapshot, {});
        onFrame(frame);
      } catch (err) {
        onStatus?.({ state: 'offline', detail: `轮询失败：${err.message}` });
      }
    };
    tick();
    this.pollTimer = setInterval(tick, this.pollMs);
  }

  /** 上报外部/注入传感器读数到真实后端滑窗。 */
  ingestSensors(craneCode, readings) {
    if (!this.loggedIn) return Promise.resolve(null);
    return this.post(API.sensorIngest, { craneCode, readings }).catch(() => null);
  }

  /** 请求真实后端的解析优化预测。 */
  previewOptimize(baseline, candidate, sample) {
    if (!this.loggedIn) return Promise.resolve(null);
    return this.post(API.optimizePreview, { baseline, params: candidate, sample }).catch(() => null);
  }

  stop() {
    this.es?.close();
    this.es = null;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}
