'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BIFieldLabels = api;
})(typeof window === 'object' ? window : null, () => {
  const process = (info) => {
    const grouping = info?.grouping;
    if (grouping?.kind === 'productType') return '产品类型';
    return grouping?.label === '责任工序' ? '责任工序' : '工序';
  };
  const field = (info, key, fallback) => (key === 'process' ? process(info) : fallback);
  const columns = (specs, info) => specs.map(([key, label]) => [key, field(info, key, label)]);
  const filters = (specs, report) =>
    report?.primary?.source === 'bi' ? columns(specs, report.biSource) : specs;
  return Object.freeze({ process, field, columns, filters });
});
