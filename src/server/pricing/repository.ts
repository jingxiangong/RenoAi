import "server-only";

import catalog from "../../../data/pricing/beta-price-catalog.json";

// Pricing and scope are released together. The retired SQL catalog cannot
// reintroduce removed rows or older values through an outage or cache hit.
export function getPriceCatalog() {
  return catalog;
}
