Direct lookups against `https://repo.hex.pm` use the official Hex registry verifier.
The Renovate worker needs `elixir` on `PATH` and a Hex 2.8.0 or later archive installed for that runtime.
The default `https://hex.pm` JSON API lookup does not require Elixir.
