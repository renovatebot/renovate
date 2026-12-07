Registry-protocol lookups, including `https://repo.hex.pm` and custom registries, use the official Hex client.
The Renovate worker needs `elixir` on `PATH`, Erlang/OTP 27 or later, and Hex 2.8.0 or later installed for that runtime (`mix local.hex --force`).
The default `https://hex.pm` JSON API lookup does not require Elixir.
