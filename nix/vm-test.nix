# The deployment's end-to-end proof, as a flake check: one machine runs
# runway's module and `services.runway-site` on the same host, with Mailpit as
# the SMTP sink, the site's Declared Client in runway's module with the same key
# file the site reads, and the sample catalogue loaded through the flake app
# devenv runs too.
#
# The script signs up, reads the verification mail from the sink and follows its
# link, signs in, reads the Feed, Likes an Image, creates a Board, Saves the
# Image to it, and reads the Board and the Likes back with the Image's marks.
#
# The guest reaches no host on the internet: QEMU's user-mode network routes
# nothing out of the guest, DHCP is off, and the script asserts that no default
# route exists.
#
# The key and the S3 secret are the test's own fixed values (as devenv's dev key
# is), not an Operator's secrets, so the store holds them. The module is handed
# a path and reads the file at run time; only that keeps a real key out of it.
{
  pkgs,
  runway,
  self,
}:
let
  system = pkgs.stdenv.hostPlatform.system;

  sampleCatalogue = pkgs.lib.getExe self.packages.${system}.sample-catalogue;

  # The test's own values, not an Operator's: a client key of 32 zero bytes in
  # base64url, and RustFS's secret. The same files runway and the site read.
  clientKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  s3Secret = "vm-test-s3-secret";
  secretsDirectory = "/run/runway-site-test-secrets";
in
pkgs.testers.runNixOSTest {
  name = "runway-site";

  nodes.machine =
    { lib, pkgs, ... }:
    {
      imports = [
        runway.nixosModules.default
        self.nixosModules.default
      ];

      services = {
        # The SMTP sink: every mail the site sends stays here, and the test
        # reads the verification link from its HTTP API.
        mailpit.instances.site = {
          listen = "127.0.0.1:8025";
          smtp = "127.0.0.1:1025";
        };

        runway = {
          api.enable = true;
          s3.secretAccessKeyFile = "${secretsDirectory}/s3-secret";

          # The Client the site is, whose key file the site's module reads too.
          clients.runway-site.keyFiles = [ "${secretsDirectory}/client-key" ];
        };

        runway-site = {
          enable = true;
          catalogue.keyFile = "${secretsDirectory}/client-key";
          smtp = {
            host = "127.0.0.1";
            port = 1025;
            tls = "none";
          };
        };
      };

      # The declared secrets, written before the units that load them.
      systemd.services.runway-site-test-secrets = {
        description = "The test's fixed Declared Client key and S3 secret, under /run";
        before = [
          "runway-rustfs-environment.service"
          "runway-api.service"
          "runway-site.service"
        ];
        requiredBy = [
          "runway-rustfs-environment.service"
          "runway-api.service"
          "runway-site.service"
        ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          RuntimeDirectory = "runway-site-test-secrets";
          UMask = "0077";
        };
        script = ''
          printf '%s' ${pkgs.lib.escapeShellArg clientKey} > "$RUNTIME_DIRECTORY/client-key"
          printf '%s' ${pkgs.lib.escapeShellArg s3Secret} > "$RUNTIME_DIRECTORY/s3-secret"
        '';
      };

      systemd.services.runway-site.after = [ "mailpit-site.service" ];

      environment.systemPackages = [
        pkgs.curl
        pkgs.jq
      ];

      # Argon2id hashes at sign-up and sign-in, and the rest of the stack, want
      # more than the test's default 1 GiB.
      virtualisation.memorySize = 2048;

      # Nothing leaves the guest: QEMU's user-mode network routes no packet out,
      # and no interface takes an address over DHCP, so no default route exists.
      virtualisation.restrictNetwork = true;
      networking.useDHCP = lib.mkForce false;
    };

  testScript = ''
    import json
    import shlex

    EMAIL = "designer@example.com"
    PASSWORD = "correct horse battery staple"
    SITE = "http://127.0.0.1:8082"

    def call(method, path, body=None):
        """One request to the site, carrying the session cookie."""
        command = (
            "curl -sS -f -b /tmp/site-cookies -c /tmp/site-cookies"
            " -X %s %s%s" % (method, SITE, path)
        )
        if body is not None:
            command += " -H 'content-type: application/json' -d " + shlex.quote(
                json.dumps(body)
            )
        return machine.succeed(command)

    machine.start()
    machine.wait_for_unit("postgresql.service")
    machine.wait_for_unit("rustfs.service")
    machine.wait_for_unit("mailpit-site.service")
    machine.wait_for_unit("runway-api.service")
    machine.wait_until_succeeds(
        "curl -fsS http://127.0.0.1:8080/v1/openapi.json | grep -q openapi"
    )

    # The sample catalogue, through the flake app devenv loads it with. It
    # writes only through runway's schema and storage, as psql's own superuser
    # and the S3 keys both services took from the same file.
    machine.succeed(
        "runuser -u postgres -- env "
        "DATABASE_URL='postgres:///runway?host=/run/postgresql&user=postgres' "
        "RUNWAY_S3_ENDPOINT='http://127.0.0.1:9000' "
        "RUNWAY_S3_ACCESS_KEY_ID='runway' "
        "RUNWAY_S3_SECRET_ACCESS_KEY=${pkgs.lib.escapeShellArg s3Secret} "
        "${sampleCatalogue}"
    )

    machine.wait_for_unit("runway-site.service")
    machine.wait_until_succeeds(
        "curl -fsS %s/api/openapi.json | grep -q openapi" % SITE
    )

    # The UI is in the packaged binary: the root and a mail link open its
    # entry page, and an unknown deep link opens the same page.
    for path in ["/", "/verify-email", "/designers/1"]:
        html = machine.succeed("curl -fsS %s%s" % (SITE, path))
        assert 'src="/js/main.js"' in html, "%s did not answer the UI" % path
    # Into a file first: `grep -q` quits at its first match, and curl then fails
    # writing to the closed pipe (exit 23) on a file that is longer than a page.
    machine.succeed("curl -fsS %s/js/main.js -o /tmp/main.js && grep -q import /tmp/main.js" % SITE)
    machine.succeed("curl -fsS %s/style.css -o /tmp/style.css && grep -q font-family /tmp/style.css" % SITE)

    # The UI's responses carry the CSP, with the catalogue's origin for images.
    csp = (
        "content-security-policy: default-src 'none'; script-src 'self';"
        " style-src 'self'; img-src 'self' http://127.0.0.1:8080;"
        " font-src 'self'; connect-src 'self'; manifest-src 'self';"
        " base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    )
    for path in ["/", "/verify-email"]:
        headers = machine.succeed(
            "curl -fsS -D - -o /dev/null %s%s" % (SITE, path)
        ).lower()
        assert csp in headers, "%s did not answer the CSP: %s" % (path, headers)

    # 1. Sign up; the site answers at once and mails the verification link.
    call(
        "POST",
        "/api/sign-up",
        {"email": EMAIL, "display_name": "Designer", "password": PASSWORD},
    )

    # 2. Read the mail the sink caught, and follow its link.
    machine.wait_until_succeeds(
        "curl -fsS 'http://127.0.0.1:8025/api/v1/messages?limit=50'"
        " | jq -e --arg to "
        + shlex.quote(EMAIL)
        + " '.messages[] | select(.To[0].Address == $to)'"
    )
    messages = json.loads(
        machine.succeed(
            "curl -fsS 'http://127.0.0.1:8025/api/v1/messages?limit=50'"
        )
    )
    mail_id = next(
        message["ID"]
        for message in messages["messages"]
        if message["To"][0]["Address"] == EMAIL
    )
    text = json.loads(
        machine.succeed("curl -fsS http://127.0.0.1:8025/api/v1/message/" + mail_id)
    )["Text"]
    token = text.split("#token=")[1].split()[0]
    call("POST", "/api/verify-email", {"token": token})

    # 3. Sign in, and read the Feed with its Renditions.
    call("POST", "/api/sign-in", {"email": EMAIL, "password": PASSWORD})
    feed = json.loads(call("GET", "/api/images?limit=5"))
    assert feed["items"], "the Feed listed no Images"
    image = feed["items"][0]
    assert image["liked"] is False, "a new User's Image is already Liked"
    assert image["board_ids"] == [], "a new User's Image is already on a Board"
    assert image["renditions"]["full"]["url"], "the Image has no full Rendition"

    # 4. Like the Image.
    call("PUT", "/api/images/%d/like" % image["id"])

    # 5. Create a Board and Save the Image to it.
    board = json.loads(call("POST", "/api/boards", {"name": "Runway"}))
    call("PUT", "/api/boards/%d/saves/%d" % (board["id"], image["id"]))

    # 6. Read the Board, the Likes and the Feed back: the Image carries both
    # marks, and the Feed marks it the same way.
    saves = json.loads(call("GET", "/api/boards/%d/saves" % board["id"]))
    assert [item["id"] for item in saves["items"]] == [
        image["id"]
    ], "the Board does not hold the Saved Image"
    saved = saves["items"][0]
    assert saved["liked"] is True, "the Saved Image is not marked as Liked"
    assert saved["board_ids"] == [board["id"]], "the Saved Image lost its Board"

    likes = json.loads(call("GET", "/api/likes"))
    assert [item["id"] for item in likes["items"]] == [
        image["id"]
    ], "the Likes do not list the Liked Image"
    assert likes["items"][0]["board_ids"] == [
        board["id"]
    ], "the Liked Image lost its Board"

    marked = next(
        item
        for item in json.loads(call("GET", "/api/images?limit=5"))["items"]
        if item["id"] == image["id"]
    )
    assert marked["liked"] is True, "the Feed does not mark the Liked Image"
    assert marked["board_ids"] == [board["id"]], "the Feed does not mark its Board"

    # No default route: the guest reaches nothing outside its own virtual
    # network and loopback, so the test never touches the internet.
    machine.succeed("test -z \"$(ip route show default)\"")
  '';
}
