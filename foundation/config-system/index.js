// index.js — FTEngine L0 foundation/config-system 全 JSON 数据驱动配置中枢统一出口。

export {
  DEFAULT_ENGINE_CONFIG_BASE_PATH,
  MAX_CONFIG_AUDIT_LOGS,
  ENGINE_CONFIG_DOMAINS,
  ENGINE_DEFAULT_CONFIG_SCHEMAS,
  isParamDescriptor,
  clampAndValidateParam,
  createFtConfigRegistry,
  getDefaultFtConfigRegistry,
} from './FtConfigRegistry.js';
