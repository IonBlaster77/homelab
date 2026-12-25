# Clears fixable findings in Seerr's own npm packages
# (docs/projects/image-patching.md). Built with the build-image
# WorkflowTemplate; not deployed on its own. Runs after drop-npm and copa.
#
# - node-gyp and tar 7.5.22 (22 findings, fixed in tar 8 only): install-time
#   tools. Only node-gyp and sqlite3's build scripts load tar; the server
#   never does (and it uses Postgres here). Removed.
# - cross-spawn 7.0.6 -> 7.1.2 (1 Critical, 2 High): same major, same
#   dependencies; files swapped in place from npm's tarball (pinned sha256).
# - nodemailer 7.0.13 and 9.1.1 -> 10.2.1: extra copies pulled in by
#   email-templates, preview-email and mailparser. Seerr itself already
#   sends through its own 10.2.1, which the links now point to.
#
# FROM: the image deployed before this step, pinned.
FROM registry.jupitertech.net/homelab/patched/seerr:v3.5.2-patched.20261222b@sha256:05547be04093c0025efb0b5a99f51e8c71ddf9003067493fa78ce1f26f2df1b6
USER root
ADD --checksum=sha256:0410553aef3843250cad63603c4d808217ac1ed9f16381879b8617696f64c101 https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.2.tgz /tmp/cs.tgz
RUN set -eu; cd /app/node_modules/.pnpm; \
    test -d tar@7.5.22; test -d cross-spawn@7.0.6; test -d nodemailer@10.2.1; \
    find /app/node_modules -type l \( -name tar -o -name node-gyp \) -delete; \
    rm -rf tar@7.5.22 node-gyp@12.2.0; \
    d=cross-spawn@7.0.6/node_modules/cross-spawn; o=$(stat -c %u:%g $d); rm -rf "$d"; mkdir "$d"; \
    tar -xzf /tmp/cs.tgz -C "$d" --strip-components=1; chown -R "$o" "$d"; rm /tmp/cs.tgz; \
    for l in email-templates@*/node_modules/nodemailer preview-email@*/node_modules/nodemailer mailparser@*/node_modules/nodemailer; do \
      test -L "$l"; ln -sfn ../../nodemailer@10.2.1/node_modules/nodemailer "$l"; done; \
    rm -rf nodemailer@7.0.13 nodemailer@9.1.1; \
    test -z "$(find /app/node_modules -xtype l \( -name nodemailer -o -name cross-spawn -o -name tar -o -name node-gyp \))"; \
    cd /app; node -e "for (const m of ['nodemailer','email-templates','sqlite3','bcrypt','sharp']) { require(m); console.log('ok', m) }"
USER node:node
