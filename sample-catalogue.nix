{
  awscli2,
  coreutils,
  postgresql_18,
  writeShellApplication,
}:
writeShellApplication {
  name = "sample-catalogue";
  runtimeInputs = [
    awscli2
    coreutils
    postgresql_18
  ];
  text = builtins.readFile ./scripts/sample-catalogue.sh;
}
