Mix.start()
Mix.Local.append_archives()

[now, intermediate, signing, record, freshness] = IO.read(:stdio, :eof) |> String.split("\n")
config = :mix_hex_core.default_config()

roots =
  Enum.map(config.repo_root_keys, fn pem ->
    [{:SubjectPublicKeyInfo, der, :not_encrypted}] = :public_key.pem_decode(pem)
    {:ok, algorithm} = :mix_hex_registry.public_key_algorithm(der)
    %{algorithm: algorithm, public_key: der, status: :KEY_ACTIVE}
  end)

opts = %{
  now: String.to_integer(now),
  root_keys: roots,
  root_threshold: config.repo_root_threshold,
  min_version: config.repo_min_key_list_version
}

lists = %{intermediate: Base.decode64!(intermediate), signing: Base.decode64!(signing)}

with {:ok, verified, _info} <- :mix_hex_registry.update_key_lists(lists, :none, opts),
     {:ok, %{signing_keys: keys}} <- :mix_hex_registry.unpack_key_lists(verified, opts),
     {:ok, payload} <-
       :mix_hex_registry.decode_and_verify_signatures(Base.decode64!(record), :package, keys),
     digest = :crypto.hash(:sha256, payload),
     {:ok, _expires} <-
       :mix_hex_registry.check_freshness(Base.decode64!(freshness), digest, keys, opts) do
  IO.write(Base.encode16(digest, case: :lower))
else
  {:error, _reason} -> IO.write("untrusted")
end
