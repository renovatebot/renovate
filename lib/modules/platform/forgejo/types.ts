/**
 * One entry of `ChangeFilesOptions.files` of the Forgejo contents API.
 */
export interface ChangeFileOperation {
  operation: 'create' | 'update' | 'delete';
  path: string;
  content?: string;
  sha?: string;
}
