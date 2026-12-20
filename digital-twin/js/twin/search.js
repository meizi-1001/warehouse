import { TwinEngine } from './engine.js';
import { OPTIMIZE_PARAMS } from './physics.js';

// 固定四单，保证各候选方案处理相同材料、相同路线，独立于正在运行的驾驶舱。
const routes = [
  ['1-103', '1-107'], ['1-112', '1-208'],
  ['1-101', '1-206'], ['1-110', '1-313'],
];

export function evaluateBatch(params) {
  const model = new TwinEngine();
  model.autoOrders = false;
  if (!model.updateParams(params)) return null;
  for (const [source, destination] of routes) {
    const from = model.materials.find(m => m.locationCode === source);
    const to = model.warehouse.slots.find(s => s.code === destination);
    if (!from || !to || model.occupied.has(destination)) return null;
    const origin = { code: source, x: from.x, y: from.y, z: from.z };
    if (!model.createOrder({ type: 'TRANSFER', materialId: from.id, from: origin, to })) return null;
  }
  const [left, right] = model.cranes;
  while (model.stats.moves < routes.length) {
    model.tick(0.1);
    if (right.x - left.x < params.safeDistance - 1e-6 || model.simNow > 3600000) return null;
  }
  return { seconds: model.simNow / 1000, energy: left.energyKwh + right.energyKwh, params };
}

// 逐项搜索两个相邻档位，以总用时优先、总用电量次之。间距不低于已采纳值。
export async function searchBatch(current) {
  const base = evaluateBatch(current);
  if (!base) return null;
  let best = base;
  for (const def of OPTIMIZE_PARAMS) {
    const value = current[def.key];
    const stride = def.key === 'safeDistance' ? 2 : 3;
    for (const direction of [-1, 1]) {
      if (def.key === 'safeDistance' && direction < 0) continue;
      const trial = Math.min(def.max, Math.max(def.min, value + direction * stride * def.step));
      if (value === trial) continue;
      await new Promise(resolve => setTimeout(resolve, 0));
      const candidate = evaluateBatch({ ...best.params, [def.key]: trial });
      if (candidate && (candidate.seconds < best.seconds ||
        (candidate.seconds === best.seconds && candidate.energy < best.energy))) best = candidate;
    }
  }
  return { base, best };
}
