import * as fanqie from './fanqie.mjs';
import * as qidian from './qidian.mjs';
import * as zongheng from './zongheng.mjs';
import * as jinjiang from './jinjiang.mjs';
import { SOURCES, sourceMeta } from '../lib/sources.mjs';

const MODULES = { fanqie, qidian, zongheng, jinjiang };

export const ADAPTERS = Object.fromEntries(
  Object.entries(MODULES).map(([id, adapter]) => [
    id,
    {
      ...sourceMeta(id),
      ...adapter,
      capabilities: {
        readable: Boolean(SOURCES[id]?.readable),
        home: Boolean(SOURCES[id]?.home),
      },
    },
  ]),
);

export const SOURCE_IDS = Object.keys(ADAPTERS);
export const READABLE_SOURCE_IDS = SOURCE_IDS.filter((id) => ADAPTERS[id].capabilities.readable);
export const HOME_SOURCE_IDS = SOURCE_IDS.filter((id) => ADAPTERS[id].capabilities.home);

export function isSource(id) {
  return Object.prototype.hasOwnProperty.call(ADAPTERS, id);
}

export function getAdapter(id) {
  return ADAPTERS[id] || null;
}

export function listSources() {
  return SOURCE_IDS.map((id) => {
    const adapter = ADAPTERS[id];
    return {
      id,
      name: adapter.name,
      shortName: adapter.shortName,
      color: adapter.color,
      readable: adapter.capabilities.readable,
      home: adapter.capabilities.home,
    };
  });
}
