Mix.start()
Mix.Local.append_archives()

runtime_error = fn message ->
  IO.write("runtime-error: " <> message)
  System.halt()
end

unless Code.ensure_loaded?(:json) do
  runtime_error.(
    "Erlang/OTP #{System.otp_release()} lacks the JSON module. Install OTP 27+ on the Renovate worker."
  )
end

Application.load(:hex)
version = Application.spec(:hex, :vsn)
upgrade = "Run mix local.hex --force in the Renovate worker environment."

cond do
  is_nil(version) ->
    runtime_error.("Hex is not installed. #{upgrade}")

  Version.compare(to_string(version), "2.8.0") == :lt ->
    runtime_error.(
      "Hex #{version} is installed; registry lookups require Hex 2.8.0 or later. #{upgrade}"
    )

  not (Code.ensure_loaded?(:mix_hex_repo) and
           function_exported?(:mix_hex_repo, :update_key_lists, 1)) ->
    runtime_error.("Hex #{version} could not load its registry verifier. #{upgrade}")

  true ->
    :ok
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
