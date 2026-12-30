This datasource returns the cache engine versions available for use on [AWS ElastiCache](https://aws.amazon.com/elasticache/) via the AWS API.

Generally speaking, AWS offers most upstream releases of the supported engines on ElastiCache.
However, new versions may not be available on ElastiCache for a few weeks or months after their release while AWS tests them.

### AWS API configuration

See [Calling AWS Services from Renovate](../../../calling-aws-services.md) for how to configure your credentials.

```json {title="Minimal IAM privileges needed for this datasource" configType=none}
{
  "Sid": "AllowCacheEngineVersionLookup",
  "Effect": "Allow",
  "Action": ["elasticache:DescribeCacheEngineVersions"],
  "Resource": "*"
}
```

Read the [AWS ElastiCache IAM reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonelasticache.html) for more information.

### Usage

Because Renovate has no manager for the AWS ElastiCache datasource, you need to help Renovate by configuring the custom manager to identify the ElastiCache dependencies you want updated.

When configuring the custom manager, you have to pass the cache engine as the `packageName`, for example `valkey`, `redis` or `memcached`.

!!! note
  For Valkey, and for Redis OSS 6 or newer, AWS only returns the `major.minor` version, for example `8.0`.
  AWS manages the patch version of these engines itself.
  So make sure that your current value has the same format, otherwise Renovate cannot compare the versions.

#### Using Terraform and the `aws-elasticache` datasource

```json title="Using a custom manager to update the ElastiCache engine version in Terraform"
{
  "customManagers": [
    {
      "description": "Update ElastiCache engine versions",
      "customType": "regex",
      "managerFilePatterns": ["/.+\\.tf$/"],
      "matchStrings": [
        "#\\s*renovate:\\s*elasticacheEngine=(?<packageName>\\S+)\\s*\\n\\s*engine_version\\s*=\\s*\"(?<currentValue>.+?)\""
      ],
      "depNameTemplate": "{{{packageName}}}",
      "datasourceTemplate": "aws-elasticache"
    }
  ]
}
```

The configuration above matches every Terraform file, and recognizes these lines:

```hcl
resource "aws_elasticache_replication_group" "this" {
  engine = "valkey"
  # renovate: elasticacheEngine=valkey
  engine_version = "8.0"
}
```

#### Keeping the parameter group family in sync

A parameter group belongs to a family that depends on the engine version, for example `valkey8` for Valkey 8.0.
This datasource only returns engine versions, so Renovate does not update the family.
Instead, derive the family from the engine version in Terraform, so that Renovate only needs to update `engine_version`.

AWS names the families differently per engine:

| Engine        | Engine version | Family         |
| ------------- | -------------- | -------------- |
| Valkey        | `8.0`          | `valkey8`      |
| Redis OSS 7+  | `7.1`          | `redis7`       |
| Redis OSS 6   | `6.2`          | `redis6.x`     |
| Redis OSS < 6 | `5.0.6`        | `redis5.0`     |
| Memcached     | `1.6.22`       | `memcached1.6` |

To see which family belongs to which engine version, run `aws elasticache describe-cache-engine-versions --engine <engine> --query 'CacheEngineVersions[].[EngineVersion,CacheParameterGroupFamily]'`.

```hcl title="Valkey"
resource "aws_elasticache_parameter_group" "this" {
  family = "valkey${split(".", var.engine_version)[0]}"
  # ...
}
```

```hcl title="Redis OSS"
locals {
  redis_version = split(".", var.engine_version)
  redis_major   = tonumber(local.redis_version[0])
  redis_family = (
    local.redis_major >= 7 ? "redis${local.redis_major}" :
    local.redis_major == 6 ? "redis6.x" :
    "redis${local.redis_version[0]}.${local.redis_version[1]}"
  )
}

resource "aws_elasticache_parameter_group" "this" {
  family = local.redis_family
  # ...
}
```

```hcl title="Memcached"
resource "aws_elasticache_parameter_group" "this" {
  family = "memcached${join(".", slice(split(".", var.engine_version), 0, 2))}"
  # ...
}
```

!!! note
  The family of a parameter group cannot be changed, so a major upgrade replaces the parameter group.
  Use `name_prefix` together with `lifecycle { create_before_destroy = true }`, so that Terraform creates the new parameter group before it removes the old one.
  If the upgrade is applied in the next maintenance window instead of immediately, the cluster still uses the old parameter group until then, so you need both parameter groups for a while.
  Depending on your use case, also set `destroy = false` in the `lifecycle` block, so that Terraform keeps the old parameter group instead of trying to delete it.
  In that case, you must delete the old parameter group manually after the upgrade.
