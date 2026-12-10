{
  description = "PaperTandem development environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    {
      devShells =
        nixpkgs.lib.genAttrs
          [
            "aarch64-darwin"
            "aarch64-linux"
            "x86_64-linux"
          ]
          (system: {
            default = import ./outputs/devshell.nix { pkgs = nixpkgs.legacyPackages.${system}; };
          });
    };
}
