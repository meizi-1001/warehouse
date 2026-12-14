/**
 * 演示库区场景（与 warehouse.json 同构，单位：毫米）。
 *
 * 说明：
 * - 坐标轴约定与 mini-wms 一致：X = 跨长方向（大车行走），Y = 跨宽方向（小车横移），Z = 起升高度。
 * - 本文件是「原型库区」的紧凑版：真实库区跨长 475 m、804 个库位，直接铺开会看不到设备细节，
 *   因此演示取 180 m × 30 m、4 行 × 14 列的等比示意布局；
 *   接入真实后端后，几何由 POST /api/v1/wms/twin/warehouse 返回（见 js/data/source-http.js），本文件只兜底。
 * - 若要换成真实库位表，把 slots.json 转成 { slots:[{code,x,y,z}] } 结构即可。
 */

// 常温钢材理论质量，尺寸 mm、密度 kg/m³、重量 kg。
export const SLAB = { width: 1250, length: 8500, thickness: 220 };
SLAB.weight = Math.round(SLAB.width * SLAB.length * SLAB.thickness * 7850 / 1e9);

/** 生成列 × 行库位网格。 */
function buildSlots() {
  const slots = [];
  const cols = 14;
  const rows = 4;
  const xOrigin = 12000;
  const yOrigin = 8000;
  const xSpacing = 12000;
  const ySpacing = 6000;
  for (let r = 1; r <= rows; r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      slots.push({
        code: `1-${r}${String(c).padStart(2, '0')}`,
        row: r,
        col: c,
        x: xOrigin + (c - 1) * xSpacing,
        y: yOrigin + (r - 1) * ySpacing,
        z: 0,
      });
    }
  }
  return slots;
}

/** 机组（加工位）分布。 */
const MACHINES = [
  { code: 'M-A', name: '机组A', x: 30000, y: 3000 },
  { code: 'M-B', name: '机组B', x: 66000, y: 3000 },
  { code: 'M-C', name: '机组C', x: 102000, y: 3000 },
  { code: 'M-D', name: '机组D', x: 138000, y: 3000 },
];

/** 料口：上料口（生成板坯）与下料口（消耗板坯）。 */
const PORTS = [
  { code: 'INLET-1', name: '上料口', kind: 'inlet', x: 6000, y: 3000, z: 0 },
  { code: 'OUTLET-1', name: '下料口', kind: 'outlet', x: 174000, y: 3000, z: 0 },
];

/** 行车：与 warehouse.json 的 cranes 段同构（两台车，保持 safeDistance 避让）。 */
const CRANES = [
  { code: '1-1', sequence: 1, safeDistance: 20000, initialX: 40000, initialY: 15000 },
  { code: '1-2', sequence: 2, safeDistance: 20000, initialX: 120000, initialY: 15000 },
];

export const SCENARIO = {
  name: '无人行车板坯库（演示原型）',
  type: 'slab',
  slab: SLAB,
  bay: { code: '1', name: '1跨', xStart: 0, xEnd: 180000, yStart: 0, yEnd: 30000 },
  /** 行车轨道高度等结构尺寸（毫米），仅用于三维表现。 */
  structure: { endClearance: 5500, railZ: 14000, girderWidth: 900, legWidth: 700 },
  cranes: CRANES,
  slots: buildSlots(),
  machines: MACHINES,
  ports: PORTS,
};

/** 初始库存：固定伪随机布点，保证每次打开演示效果一致。 */
export function initialMaterials(scenario = SCENARIO) {
  const slots = scenario.slots.slice();
  let seed = 20260813;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = slots.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  const grades = ['DC01', 'DC03', 'Q235B', 'SPHC', 'IF钢'];
  const take = Math.min(28, slots.length);
  const materials = [];
  for (let i = 0; i < take; i += 1) {
    const slot = slots[i];
    materials.push({
      id: i + 1,
      code: `SLAB-${String(1001 + i)}`,
      status: '库存',
      steelGrade: grades[i % grades.length],
      weight: scenario.slab.weight,
      width: scenario.slab.width,
      length: scenario.slab.length,
      thickness: scenario.slab.thickness,
      locationCode: slot.code,
      x: slot.x,
      y: slot.y,
      z: slot.z,
    });
  }
  return materials;
}
