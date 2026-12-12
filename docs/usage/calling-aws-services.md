# Calling AWS Services from Renovate

When one of Renovate's inbuilt datasources interacts with AWS services, Renovate finds the credentials and the region like the AWS SDK for JavaScript does.
This allows you to provide credentials and configuration to it, as if you were interacting with other tools, like the `aws` CLI.

For example:

- Set the region via the `AWS_REGION` environment variable or your `~/.aws/config` file
- Provide credentials via the `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` environment variables or your `~/.aws/credentials` file
- Select the profile to use via `AWS_PROFILE` environment variable

!!! tip
  Read the [AWS Developer Guide - Configuring the SDK for JavaScript](https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/configuring-the-jssdk.html) for more information on these configuration options.

The `aws-machine-image`, `aws-rds` and `aws-eks-addon` datasources, and the ECR authentication of the Docker datasource and the Helm manager, sign their AWS API requests themselves and send them with Renovate's HTTP client, so your proxy settings and `hostRules` options like `timeout` apply to them.
They always call the standard regional endpoint, for example `ec2.us-east-1.amazonaws.com` or `api.ecr.cn-north-1.amazonaws.com.cn`.
The AWS SDK endpoint settings, like `AWS_ENDPOINT_URL`, `AWS_USE_FIPS_ENDPOINT` and `AWS_USE_DUALSTACK_ENDPOINT`, do not apply to these requests.
