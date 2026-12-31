// FtWeb3dBackendRegistry.js — L1 跨 Web 3D 驱动注册表、活动驱动切换与零全局污染适配构造器（<=180L）。

import {
  assertValidWeb3dBackendDriver,
  validateWeb3dBackendDriver,
} from './FtWeb3dBackendContract.js';
import { createFtThreeBackendDriver } from './three-driver/FtThreeBackendDriver.js';
import { createFtMockWeb3dDriver } from './FtMockWeb3dDriver.js';

/** 鸭子类型识别外部传入的 Three.js 命名空间，保持对旧 deps.THREE 零破坏向后兼容。 */
export function isThreeNamespaceLike(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.REVISION !== undefined) return true;
  return typeof candidate.Vector3 === 'function'
    && (typeof candidate.ShaderMaterial === 'function' || typeof candidate.WebGLRenderer === 'function' || typeof candidate.BufferGeometry === 'function');
}

/** 创建独立作用域的驱动注册表实例（零全局状态污染，支持多视口/单测隔离）。 */
export function createBackendRegistry() {
  const driverEntries = new Map();
  let activeDriverName = null;

  function registerBackendDriver(name, driverOrFactory, { setActive = false, overwrite = true } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('[FtWeb3dBackendRegistry] 驱动名称必须为非空字符串');
    if (!overwrite && driverEntries.has(cleanName)) {
      throw new Error(`[FtWeb3dBackendRegistry] 驱动 "${cleanName}" 已注册且禁止覆写`);
    }
    const isFactory = typeof driverOrFactory === 'function';
    if (!isFactory) assertValidWeb3dBackendDriver(driverOrFactory, `registerBackendDriver:${cleanName}`);
    driverEntries.set(cleanName, {
      isFactory,
      factory: isFactory ? driverOrFactory : null,
      instance: isFactory ? null : driverOrFactory,
    });
    if (setActive || activeDriverName === null) activeDriverName = cleanName;
    return cleanName;
  }

  function unregisterBackendDriver(name) {
    const cleanName = String(name || '').trim();
    const removed = driverEntries.delete(cleanName);
    if (activeDriverName === cleanName) {
      const next = driverEntries.keys().next();
      activeDriverName = next.done ? null : next.value;
    }
    return removed;
  }

  function listRegisteredBackendDrivers() {
    return Array.from(driverEntries.keys());
  }

  function resolveBackendDriver(name, factoryOptions = undefined) {
    const cleanName = String(name || '').trim();
    const entry = driverEntries.get(cleanName);
    if (!entry) {
      throw new Error(`[FtWeb3dBackendRegistry] 未找到已注册的 3D 驱动: "${cleanName}"`);
    }
    if (!entry.isFactory) return entry.instance;
    const built = entry.factory(factoryOptions);
    assertValidWeb3dBackendDriver(built, `resolveBackendDriver:${cleanName}`);
    return built;
  }

  function setActiveBackendDriver(name) {
    const cleanName = String(name || '').trim();
    if (!driverEntries.has(cleanName)) {
      throw new Error(`[FtWeb3dBackendRegistry] 无法切换活动驱动，未注册: "${cleanName}"`);
    }
    activeDriverName = cleanName;
    return resolveBackendDriver(cleanName);
  }

  function getActiveBackendDriver() {
    if (!activeDriverName) return null;
    return resolveBackendDriver(activeDriverName);
  }

  /**
   * 统一获取后端适配器：支持传入合规驱动、已注册驱动名、旧版 Three.js 命名空间或复用活动驱动。
   */
  function createBackendAdapter(driverOrThree = null, options = {}) {
    if (driverOrThree === null || driverOrThree === undefined) {
      const active = getActiveBackendDriver();
      if (active) return active;
      if (options.fallbackToMock) return createFtMockWeb3dDriver(options);
      throw new Error('[FtWeb3dBackendRegistry] 未传入驱动且当前无活动驱动（可注册驱动、传入 Three 命名空间或显式传 { fallbackToMock: true }）');
    }
    if (typeof driverOrThree === 'string') {
      return resolveBackendDriver(driverOrThree, options);
    }
    if (validateWeb3dBackendDriver(driverOrThree).valid) {
      return driverOrThree;
    }
    if (isThreeNamespaceLike(driverOrThree)) {
      return createFtThreeBackendDriver(driverOrThree, options);
    }
    assertValidWeb3dBackendDriver(driverOrThree, 'createBackendAdapter');
    return driverOrThree;
  }

  function resetBackendRegistry() {
    driverEntries.clear();
    activeDriverName = null;
  }

  return Object.freeze({
    registerBackendDriver,
    unregisterBackendDriver,
    listRegisteredBackendDrivers,
    resolveBackendDriver,
    setActiveBackendDriver,
    getActiveBackendDriver,
    createBackendAdapter,
    resetBackendRegistry,
  });
}

const defaultRegistry = createBackendRegistry();

export const registerBackendDriver = defaultRegistry.registerBackendDriver;
export const unregisterBackendDriver = defaultRegistry.unregisterBackendDriver;
export const listRegisteredBackendDrivers = defaultRegistry.listRegisteredBackendDrivers;
export const resolveBackendDriver = defaultRegistry.resolveBackendDriver;
export const setActiveBackendDriver = defaultRegistry.setActiveBackendDriver;
export const getActiveBackendDriver = defaultRegistry.getActiveBackendDriver;
export const createBackendAdapter = defaultRegistry.createBackendAdapter;
export const resetBackendRegistry = defaultRegistry.resetBackendRegistry;
