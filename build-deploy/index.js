// index.js — FTEngine/build-deploy 独立跨端打包与设备发布组件统一出口（正式发布包 0 B 物理剥离）。

export {
  FT_BUILD_PROFILE_CATALOG,
  createFtBuildProfileModel,
} from './FtBuildProfileModel.js';

export {
  createFtBuildReportView,
} from './FtBuildReportView.js';

export {
  createFtBuildSettingsPanel,
} from './FtBuildSettingsPanel.js';

export {
  FT_BUDGET_VERDICTS,
  resolvePlatformBudgetProfile,
  auditAssetCompressionAndBudget,
  auditAcrossAllFivePlatforms,
} from './FtAssetCompressionBudgetAdvisor.js';
