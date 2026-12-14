{
  aws-lc,
  lib,
  pkg-config,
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
      ./data
      ./migrations
      ./src
      ./ui
    ];
  };

  cargoLock.lockFile = ./Cargo.lock;

  # aws-lc-sys, through sqlx's rustls support, links nixpkgs' AWS-LC instead of
  # building its own copy: the cargo setup hook asks for the system one.
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ aws-lc ];
  env.AWS_LC_SYS_USE_SYSTEM = "1";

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
