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

      nixosModules.default = import ./nix/module.nix { inherit self; };

      packages = forEachSystem (
        pkgs: _system:
        let
          runway-site = pkgs.callPackage ./package.nix { };
          sample-catalogue = pkgs.callPackage ./sample-catalogue.nix { };
        in
        {
          inherit runway-site sample-catalogue;
          default = runway-site;
          sample-catalogue-test = pkgs.callPackage ./sample-catalogue-test.nix {
            inherit sample-catalogue;
          };
          schema-test = pkgs.callPackage ./schema-test.nix { };
        }
      );

      apps = forEachSystem (
        _pkgs: _system: {
          default = {
            type = "app";
            program = lib.getExe self.packages.${_system}.schema-test;
          };
          sample-catalogue = {
            type = "app";
            program = lib.getExe self.packages.${_system}.sample-catalogue;
          };
          sample-catalogue-test = {
            type = "app";
            program = lib.getExe self.packages.${_system}.sample-catalogue-test;
          };
          schema-test = {
            type = "app";
            program = lib.getExe self.packages.${_system}.schema-test;
          };
        }
      );

      checks = forEachSystem (
        pkgs: system: {
          inherit (self.packages.${system}) sample-catalogue sample-catalogue-test runway-site;
          module-import = import ./nix/module-import-test.nix {
            inherit (pkgs) lib;
            inherit pkgs self;
          };
        }
      );

      formatter = forEachSystem (pkgs: _system: pkgs.nixfmt-tree);
    };
}
