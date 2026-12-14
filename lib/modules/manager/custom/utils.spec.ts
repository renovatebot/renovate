import { partial } from '~test/util.ts';
import type { PackageDependency } from '../types.ts';
import * as utils from './utils.ts';

describe('modules/manager/custom/utils', () => {
  describe('markDigestPinningUnsupported', () => {
    it('marks only dependencies without a digest', () => {
      const deps: PackageDependency[] = [
        { depName: 'foo', currentValue: '1.0.0' },
        { depName: 'bar', currentValue: '1.0.0', currentDigest: 'sha256:abc' },
      ];

      utils.markDigestPinningUnsupported(deps);

      expect(deps).toEqual([
        {
          depName: 'foo',
          currentValue: '1.0.0',
          digestPinningUnsupported: true,
        },
        { depName: 'bar', currentValue: '1.0.0', currentDigest: 'sha256:abc' },
      ]);
    });
  });

  describe('substituteRegistryAliases', () => {
    it('replaces in registryUrls when present', () => {
      const dep = partial<PackageDependency>({
        registryUrls: ['https://foo.example.com/bar'],
      });
      utils.substituteRegistryAliases(dep, {
        'https://foo.example.com': 'https://bar.example.com',
      });
      expect(dep.registryUrls).toEqual(['https://bar.example.com/bar']);
    });

    it('doesnt replace in registryUrls when not present', () => {
      const dep = partial<PackageDependency>({
        registryUrls: ['https://foo.example.com/bar'],
      });
      utils.substituteRegistryAliases(dep, {
        'https://replace.example.com': 'https://bar.example.com',
      });
      expect(dep.registryUrls).toEqual(['https://foo.example.com/bar']);
    });

    it('replaces in packageName when registryUrls absent', () => {
      const dep = partial<PackageDependency>({
        packageName: 'foo/bar',
      });
      utils.substituteRegistryAliases(dep, { foo: 'baz' });
      expect(dep.packageName).toBe('baz/bar');
    });

    it('doesnt replace packageName when not matching', () => {
      const dep = partial<PackageDependency>({
        packageName: 'foo/bar',
      });
      utils.substituteRegistryAliases(dep, { abc: 'def' });
      expect(dep.packageName).toBe('foo/bar');
    });

    it('doesnt replace depName when not matching', () => {
      const dep = partial<PackageDependency>({
        depName: 'foo/bar',
      });
      utils.substituteRegistryAliases(dep, { abc: 'def' });
      expect(dep.packageName).toBe(undefined);
    });

    it('creates packageName from depName when neither registryUrls nor packageName present', () => {
      const dep = partial<PackageDependency>({
        depName: 'foo/bar',
      });
      utils.substituteRegistryAliases(dep, { foo: 'baz' });
      expect(dep.packageName).toBe('baz/bar');
    });

    it('replaces original length instead of replacement length', () => {
      const dep = partial<PackageDependency>({
        depName: 'short/bar',
      });
      utils.substituteRegistryAliases(dep, { short: 'longer' });
      expect(dep.packageName).toBe('longer/bar');
    });

    it('only replaces a single alias', () => {
      const dep = partial<PackageDependency>({
        depName: 'a',
      });
      utils.substituteRegistryAliases(dep, { a: 'b', b: 'c' });
      expect(dep.packageName).toBe('b');
    });

    it('does nothing when registryUrls, packageName and depName are all absent', () => {
      const dep = partial<PackageDependency>({});
      utils.substituteRegistryAliases(dep, { foo: 'baz' });
      expect(dep.packageName).toBeUndefined();
      expect(dep.registryUrls).toBeUndefined();
    });
    it('doesnt substitute when registry alias does not match', () => {
      const s = utils.substituteRegistryAlias('baz/abc', { foo: 'bar' });
      expect(s).toBe('baz/abc');
    });
    it('substitutes when registry alias matches followed by a /', () => {
      const s = utils.substituteRegistryAlias('foo/abc', { foo: 'bar' });
      expect(s).toBe('bar/abc');
    });
    it('substitutes when registry alias is the entire string', () => {
      const s = utils.substituteRegistryAlias('foo', { foo: 'bar' });
      expect(s).toBe('bar');
    });
    it('doesnt substitutes when registry alias is not followed by a /', () => {
      const s = utils.substituteRegistryAlias('foobar/abc', { foo: 'baz' });
      expect(s).toBe('foobar/abc');
    });
    it('substitutes when registry alias ends with a /', () => {
      const s = utils.substituteRegistryAlias('foo/abc', { 'foo/': 'bar/' });
      expect(s).toBe('bar/abc');
    });
  });
});
