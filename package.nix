{
  lib,
  rustPlatform,
}:
let
  version = (lib.importTOML ./Cargo.toml).package.version;
in
rustPlatform.buildRustPackage {
  pname = "runway-site";
  inherit version;

  # Only what the build reads, so a change to the README does not rebuild.
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./Cargo.toml
      ./Cargo.lock
      ./migrations
      ./src
    ];
  };

  cargoLock.lockFile = ./Cargo.lock;

  # Only the unit tests: the end-to-end tests need Postgres and run in
  # `devenv test`.
  cargoTestFlags = [
    "--lib"
    "--bins"
  ];

  meta = {
    description = "The runway-site backend: the site's JSON API on Postgres";
    license = lib.licenses.mit;
    mainProgram = "runway-site";
  };
}
