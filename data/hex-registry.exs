Mix.start()
Mix.Local.append_archives()

unless Code.ensure_loaded?(:json) and Code.ensure_loaded?(:mix_hex_repo) and
         function_exported?(:mix_hex_repo, :update_key_lists, 1) do
  IO.write("unsupported-runtime")
  System.halt()
end

# Renovate has already fetched these responses using its host rules and proxy.
defmodule RenovateHTTP do
  def request(:get, url, _, _, input) do
    case URI.parse(url).path do
      "/packages/" <> _ ->
        {:ok, {200, input["headers"], Base.decode64!(input["record"])}}

      "/keys/" <> name ->
        {:ok, {200, %{}, Base.decode64!(Map.fetch!(input["keys"], name))}}
    end
  end
end

input = IO.read(:stdio, :eof) |> :json.decode()
name = input["name"]
repo = input["repository"]

config =
  Map.merge(:mix_hex_core.default_config(), %{
    http_adapter: {RenovateHTTP, input},
    repo_name: repo,
    repo_verify_origin: is_binary(repo)
  })

config =
  if Map.has_key?(input, "keys") do
    with {:ok, lists, _info} <- :mix_hex_repo.update_key_lists(config) do
      {:ok, %{config | repo_key_lists: lists}}
    end
  else
    key = input["publicKey"]

    {:ok,
     %{config | repo_root_keys: :undefined, repo_public_key: key, repo_verify: is_binary(key)}}
  end

result =
  with {:ok, config} <- config,
       {:ok, {200, _, %{name: ^name, releases: releases}}} <-
         :mix_hex_repo.get_package(config, name) do
    for %{version: version} = release <- releases, version != "" do
      if release[:retired], do: %{version: version, isDeprecated: true}, else: %{version: version}
    end
  else
    _ -> []
  end

IO.write(:json.encode(result))
