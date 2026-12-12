{
  description = "runway-site: the site's Postgres schema as sqlx migrations, and its schema harness";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forEachSystem = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system} system);
    in
    {
      packages = forEachSystem (
        pkgs: _system: {
          schema-test = pkgs.callPackage ./schema-test.nix { };
        }
      );

      apps = forEachSystem (
        _pkgs: _system: {
          default = {
            type = "app";
            program = lib.getExe self.packages.${_system}.schema-test;
          };
          schema-test = {
            type = "app";
            program = lib.getExe self.packages.${_system}.schema-test;
          };
        }
      );

      formatter = forEachSystem (pkgs: _system: pkgs.nixfmt-tree);
    };
}
