import * as utils from './utils.ts';

describe('modules/platform/bitbucket/utils', () => {
  describe('fields filters', () => {
    it.each([
      utils.statusesFieldsFilter,
      utils.commentsFieldsFilter,
      utils.tasksFieldsFilter,
      utils.effectiveReviewersFieldsFilter,
    ])('requests the next page link for the paginated filter %s', (filter) => {
      const fields = filter.split(',');

      expect(fields).toContain('next');
      expect(fields.slice(1)).toSatisfyAll<string>((field) =>
        field.startsWith('values.'),
      );
    });

    it('requests the same fields for a single and a listed pull request', () => {
      expect(utils.prListFieldsFilter.split(',')).toEqual(
        utils.prFieldsFilter.split(',').map((field) => `values.${field}`),
      );
    });
  });
});
