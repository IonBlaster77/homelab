# Second step of the FlareSolverr patch (docs/projects/image-patching.md).
# Built on top of the image with updated system packages; not deployed on its own.
#
# 1. Python: certifi, urllib3 and setuptools updated (setuptools bundles old
#    wheel and jaraco.context copies). They unpack in a throwaway stage.
# 2. selenium-manager, Selenium's driver downloader (a Rust program with an old
#    zip library, for three systems), is removed: Selenium only runs it when no
#    driver path is given, and FlareSolverr always gives /app/chromedriver.
# 3. chromedriver: the updated chromium-driver package puts a new driver in
#    /usr/bin, but FlareSolverr runs the copy its own Dockerfile moved to /app,
#    and a driver whose major version differs from Chromium's refuses to start.
#    Move the new one there; stop if the versions differ.
ARG BASE=registry.jupitertech.net/ghcr/flaresolverr/flaresolverr:v3.5.2@sha256:c80ae007ce2ccdcd217a12426e4f039ef763ff90738c808d38810c3e59323767
FROM ${BASE} AS libs
USER root
RUN pip install --no-cache-dir --no-deps --no-compile --only-binary :all: --target /new certifi==2026.11.20 urllib3==2.8.1 setuptools==84.2.1 && rm -rf /new/bin
FROM ${BASE}
USER root
RUN set -eu; cd /usr/local/lib/python3.11/site-packages; ls -d certifi urllib3 setuptools; \
    rm -rf certifi certifi-*.dist-info urllib3 urllib3-*.dist-info setuptools setuptools-*.dist-info pkg_resources _distutils_hack distutils-precedence.pth; \
    rm selenium/webdriver/common/linux/selenium-manager selenium/webdriver/common/macos/selenium-manager selenium/webdriver/common/windows/selenium-manager.exe selenium/webdriver/common/selenium-manager.cdx.json
COPY --from=libs /new/ /usr/local/lib/python3.11/site-packages/
RUN set -eu; \
    browser=$(chromium --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'); \
    driver=$(/usr/bin/chromedriver --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+'); \
    echo "chromium $browser, packaged chromedriver $driver, old /app/chromedriver $(/app/chromedriver --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+')"; \
    [ "$browser" = "$driver" ]; \
    mv /usr/bin/chromedriver /app/chromedriver; \
    chown flaresolverr:flaresolverr /app/chromedriver; \
    /app/chromedriver --version; \
    cd /app; PYTHONDONTWRITEBYTECODE=1 python -c "import certifi, urllib3, requests, selenium.webdriver, undetected_chromedriver; print(certifi.__version__, urllib3.__version__)"
# 4. vim, curl and pip are never used here: removed. The virtual display (Xvfb) stays.
COPY trim.sh /trim.sh
RUN set -eu; bash /trim.sh vim vim-common vim-runtime curl; rm /trim.sh; \
    rm -rf /usr/local/lib/python3.11/site-packages/pip /usr/local/lib/python3.11/site-packages/pip-*.dist-info /usr/local/bin/pip*; \
    cd /app; PYTHONDONTWRITEBYTECODE=1 python -c "import requests, selenium.webdriver, undetected_chromedriver, xvfbwrapper"; \
    command -v Xvfb; printf '<h1 id=a>x</h1><script>a.textContent="render"+"-ok"</script>' > /tmp/t.html; \
    setpriv --reuid 1000 --regid 1000 --clear-groups env HOME=/tmp/h chromium --headless --no-sandbox --disable-gpu --disable-dev-shm-usage --user-data-dir=/tmp/h/p --dump-dom file:///tmp/t.html 2>/dev/null | grep render-ok; rm -rf /tmp/h /tmp/t.html
USER flaresolverr
