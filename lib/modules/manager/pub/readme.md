This manager is used to keep pubspec files up-to-date.

### Default `rangeStrategy=auto` behavior

Renovate's default [`rangeStrategy`](../../../configuration-options.md#rangestrategy) is `"auto"`.
Here is how `"auto"` works with the `pub` manager:

| Version type             | New version | Old range        | New range after update | What Renovate does                                         |
| :----------------------- | :---------- | :--------------- | :--------------------- | :--------------------------------------------------------- |
| Complex range            | `3.6.0`     | `>=3.4.0 <3.6.0` | `>=3.4.0 <3.7.0`       | Widen range to include the new version.                    |
| Caret range              | `2.0.0`     | `^1.2.3`         | `^2.0.0`               | Replace the range with a new one that matches the version. |
| Exact version constraint | `2.0.0`     | `1.2.3`          | `2.0.0`                | Replace old version with new version.                      |
