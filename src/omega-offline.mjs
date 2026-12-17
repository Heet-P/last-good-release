import { classifyUi } from './gitproxy-replay.mjs';

const listings = {
  '1.19.2': 'package/package.json\npackage/build/index.html\npackage/build/assets/fixture.css',
  '2.1.0': 'package/package.json\npackage/src/ui/index.html',
  '2.1.1': 'package/package.json\npackage/dist/build/index.html\npackage/dist/build/assets/fixture.css'
};

export function inspectOfflineRelease(release) {
  return { ...release, ...classifyUi(listings[release.version]), integrity: null, tarballUrl: null };
}

/** @type {import('@future-agi/omega-core').ModelProvider} */
export const offlineTestProvider = {
  id: 'deterministic-offline-test',
  supports: ['text'],
  billing: 'free',
  async generate({ agent }) {
    return {
      content: agent.id === 'release-investigator'
        ? 'Deterministic offline test note: compare the three fixture listings; they are not registry evidence.'
        : 'Deterministic offline test note: check the machine result. The upstream fix is a positive control, not our repair.'
    };
  }
};
