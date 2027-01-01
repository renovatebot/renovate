import type { RenovateConfig } from '~test/util.ts';
import * as fileMatch from './file-match.ts';

describe('workers/repository/extract/file-match', () => {
  const fileList = ['package.json', 'frontend/package.json'];

  describe('getIncludedFiles()', () => {
    it('returns fileList if no includePaths', () => {
      const res = fileMatch.getIncludedFiles(fileList, []);
      expect(res).toEqual(fileList);
    });

    it('returns exact matches', () => {
      const includePaths = ['frontend/package.json'];
      const res = fileMatch.getIncludedFiles(fileList, includePaths);
      expect(res).toEqual(['frontend/package.json']);
    });

    it('returns minimatch matches', () => {
      const includePaths = ['frontend/**'];
      const res = fileMatch.getIncludedFiles(fileList, includePaths);
      expect(res).toEqual(['frontend/package.json']);
    });
  });

  describe('filterIgnoredFiles()', () => {
    it('returns fileList if no ignoredPaths', () => {
      const res = fileMatch.filterIgnoredFiles(fileList, []);
      expect(res).toEqual(fileList);
    });

    it('ignores partial matches', () => {
      const ignoredPaths = ['frontend'];
      const res = fileMatch.filterIgnoredFiles(fileList, ignoredPaths);
      expect(res).toEqual(['package.json']);
    });

    it('returns minimatch matches', () => {
      const ignoredPaths = ['frontend/**'];
      const res = fileMatch.filterIgnoredFiles(fileList, ignoredPaths);
      expect(res).toEqual(['package.json']);
    });
  });

  describe('getMatchingFiles()', () => {
    const config: RenovateConfig = {
      includePaths: [],
      ignorePaths: [],
      manager: 'npm',
      managerFilePatterns: ['/(^|/)package\\.json$/'],
    };

    it('returns npm files', () => {
      fileList.push('Dockerfile');
      const res = fileMatch.getMatchingFiles(config, fileList, {});
      expect(res).toEqual(['frontend/package.json', 'package.json']);
    });

    it('deduplicates', () => {
      config.managerFilePatterns?.push('package.json');
      const res = fileMatch.getMatchingFiles(config, fileList, {});
      expect(res).toEqual(['frontend/package.json', 'package.json']);
    });

    it('filters the file list once per includePaths and ignorePaths', () => {
      const filteredFileLists: Record<string, string[]> = {};
      const npmConfig: RenovateConfig = {
        includePaths: [],
        ignorePaths: ['frontend/**'],
        manager: 'npm',
        managerFilePatterns: ['/(^|/)package\\.json$/'],
      };
      const dockerConfig: RenovateConfig = {
        ...npmConfig,
        ignorePaths: ['frontend/**'],
        manager: 'dockerfile',
        managerFilePatterns: ['/(^|/)Dockerfile$/'],
      };
      const otherConfig: RenovateConfig = { ...npmConfig, ignorePaths: [] };

      const npmFiles = fileMatch.getMatchingFiles(
        npmConfig,
        ['package.json', 'frontend/package.json'],
        filteredFileLists,
      );
      // the list was already filtered for these paths, so the new one is not used
      const dockerFiles = fileMatch.getMatchingFiles(
        dockerConfig,
        ['Dockerfile', 'frontend/Dockerfile'],
        filteredFileLists,
      );
      const otherFiles = fileMatch.getMatchingFiles(
        otherConfig,
        ['package.json', 'frontend/package.json'],
        filteredFileLists,
      );

      expect(npmFiles).toEqual(['package.json']);
      expect(dockerFiles).toEqual([]);
      expect(otherFiles).toEqual(['frontend/package.json', 'package.json']);
      expect(Object.keys(filteredFileLists)).toHaveLength(2);
    });
  });
});
