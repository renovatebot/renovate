This datasource returns releases from the [Adoptium](https://adoptium.net/) API.

It uses `image_type=<jre|jdk>&project=jdk&release_type=ga&sort_method=DATE&sort_order=DESC` as filter parameters.
This means that the datasource finds:

- JRE or JDK images
- with a JDK project
- which have the General Availability status
  And finally, the results are sorted in descending order.

When Renovate contacts the Adoptium API, it fetches 50 pages.
Each page has 50 items.
So 2500 items are fetched from the API in total.

If you want to get releases which come with the JDK, set the `packageName` to `java-jdk` or `java`.

If you want to get releases which come with the JRE, set the `packageName` to `java-jre`.
LTS releases of Java will have a version that comes with the JRE.
Non-LTS releases may not always include the JRE.

Additionally you can filter by `os` and `architecture`.
For example, to get only Linux x64 jre releases, you can pass `java-jre?os=linux&architecture=x64` as `packageName`.
See <https://api.adoptium.net/q/swagger-ui/#/Release%20Info/getReleaseVersions> for allowed values.

Use `java?system=true` to let renovate detect the current `os` and `architecture`.

For `temurin-jdk`, `temurin-jre`, `oracle-graalvm-jdk` and `oracle-graalvm-jre`, the datasource returns releases from [mise-java](https://mise-java.jdx.dev/), the catalog that mise installs Java from.
These releases use mise's version names, for example `21.0.13.1+2.0.LTS` for an Eclipse Temurin out-of-band release.
Builds with a feature that mise puts in the version name, such as `musl`, are not returned.
They default to Linux x86_64; pass `os` and `architecture` (for example `temurin-jdk?os=macosx&architecture=aarch64`), or `system=true`, to use another platform.
