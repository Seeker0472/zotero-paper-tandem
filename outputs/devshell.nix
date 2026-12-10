{ pkgs }:

pkgs.mkShell {
  packages = [
    (pkgs.python3.withPackages (ps: [ ps.pymupdf ]))
    pkgs.nodejs
  ];
}
