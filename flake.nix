{
  description = "runway-site: the site's backend and Postgres schema, with its schema harness";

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
      overlays.default = final: _prev: {
        runway-site = final.callPackage ./package.nix { };
      };

      packages = forEachSystem (
        pkgs: _system:
        let
          runway-site = pkgs.callPackage ./package.nix { };
        in
        {
          inherit runway-site;
          default = runway-site;
          schema-test = pkgs.callPackage ./schema-test.nix { };
        }
      );

      apps = forEachSystem (
        _pkgs: system:
        let
          packages = self.packages.${system};
        in
        {
          default = {
            type = "app";
            program = lib.getExe packages.runway-site;
          };
          runway-site = {
            type = "app";
            program = lib.getExe packages.runway-site;
          };
          schema-test = {
            type = "app";
            program = lib.getExe packages.schema-test;
          };
        }
      );

      checks = forEachSystem (
        _pkgs: system: {
          runway-site = self.packages.${system}.runway-site;
        }
      );

      formatter = forEachSystem (pkgs: _system: pkgs.nixfmt-tree);
    };
}
