/**
 * Compatibility barrel preserving all public repository exports and signatures.
 * Domain implementations live under `./repos/`.
 */
export { listDatasets, listRecordsByDataset } from './repos/datasets';
export { checkSaveDuplicates } from './repos/dedupe';
export { saveFieldsRecord } from './repos/saveFields';
export { saveListBatch } from './repos/saveList';
export { saveTextRecord } from './repos/saveText';
export {
  deleteTemplate,
  duplicateTemplate,
  exportTemplates,
  getTemplateById,
  importTemplates,
  listTemplates,
  saveListTemplate,
  saveTemplate,
  updateListTemplate,
  updateTemplate,
} from './repos/templates';
