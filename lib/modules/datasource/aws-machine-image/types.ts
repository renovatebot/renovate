import type { AwsQueryFilter } from '../../../util/aws/request.ts';

export interface AwsClientConfig {
  region?: string;
  profile?: string;
}

export type ParsedConfig = [AwsQueryFilter | AwsClientConfig];

/** The fields of an EC2 `DescribeImages` result item which Renovate uses */
export interface Image {
  ImageId?: string;
  Name?: string;
  CreationDate?: string;
  DeprecationTime?: string;
}
