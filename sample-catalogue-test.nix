{
  awscli2,
  coreutils,
  lib,
  postgresql_18,
  sample-catalogue,
  sqlx-cli,
  writeShellApplication,
}:
writeShellApplication {
  name = "sample-catalogue-test";
  runtimeInputs = [
    awscli2
    coreutils
    postgresql_18
    sqlx-cli
  ];
  text = ''
    export RUNWAY_SAMPLE_CATALOGUE=${lib.getExe sample-catalogue}
  ''
  + builtins.readFile ./scripts/sample-catalogue-test.sh;
}
