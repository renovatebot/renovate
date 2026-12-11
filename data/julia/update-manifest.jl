# Updates the manifest at `ARGS[1]`, relative to the project, to the versions
# in the rest of `ARGS`, given as `Name@version`, or, without any, updates all
# packages. Pkg finds the packages in General and in the registries at the
# URLs on the lines of `RENOVATE_JULIA_REGISTRY_URLS`.
#
# Julia picks the manifest by its own version, so the script checks that it
# picked `ARGS[1]`. A Julia other than the one that wrote the manifest would
# rewrite its `julia_version` and standard library entries, and Julia 1.7
# would rewrite a manifest without `julia_version` in its newer format, so the
# script refuses to run then.

import Pkg, TOML

env = Pkg.Types.EnvCache()
env.manifest_file == abspath(ARGS[1]) ||
    error("Julia $VERSION uses $(env.manifest_file), not $(ARGS[1])")

# As Pkg writes it: without the build, and with the first prerelease part only.
prerelease = isempty(VERSION.prerelease) ? () : (VERSION.prerelease[1],)
running = VersionNumber(VERSION.major, VERSION.minor, VERSION.patch, prerelease)
manifest_version = get(TOML.parsefile(env.manifest_file), "julia_version", nothing)
if manifest_version !== nothing
    VersionNumber(manifest_version) == running ||
        error("Julia $manifest_version wrote $(ARGS[1]), but this is Julia $running")
elseif VERSION >= v"1.7"
    error("Julia 1.6 or older wrote $(ARGS[1]), but this is Julia $running")
end

# Pkg installs General only into a depot stack without any registry. General
# goes into the last depot, which the repositories share, the other registries
# into the first, which is kept for this repository.
const general_uuid = Base.UUID("23338594-aafe-5451-b93e-139f81909106")
registries = @static if VERSION < v"1.7"
    Pkg.Types.collect_registries()
else
    Pkg.Registry.reachable_registries()
end
if !any(registry -> registry.uuid == general_uuid, registries)
    depots = copy(DEPOT_PATH)
    copy!(DEPOT_PATH, [last(depots)])
    try
        Pkg.Registry.add("General")
    finally
        copy!(DEPOT_PATH, depots)
    end
end
registry_urls = split(get(ENV, "RENOVATE_JULIA_REGISTRY_URLS", ""), '\n'; keepempty = false)
isempty(registry_urls) ||
    Pkg.Registry.add([Pkg.RegistrySpec(url = String(url)) for url in registry_urls])

# The UUID tells apart packages of the same name in different registries.
deps = get(TOML.parsefile(env.project_file), "deps", Dict{String,Any}())
specs = [
    Pkg.PackageSpec(
        name = String(name),
        uuid = Base.UUID(deps[name]),
        version = VersionNumber(version),
    )
    for (name, version) in (split(arg, '@'; limit = 2) for arg in ARGS[2:end])
    if haskey(deps, name)
]
if length(ARGS) == 1
    Pkg.update()
elseif !isempty(specs)
    Pkg.add(specs)
end
