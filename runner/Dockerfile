# CMA Desk tool runner: the AWS tool runner image (built by build.sh from the AWS bundle) plus
# the tools the skills and the agent's commands use.
#
# USER and ENTRYPOINT are the base image's: the tool runner starts as root to mount the session's
# S3 folders and then runs every tool as 65534.
ARG BASE
FROM ${BASE}

# The ca-certificates package is left out on purpose: the base image already holds the CA bundle
# it trusts at /etc/ssl/certs/ca-certificates.crt, and the package would replace it.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      python3 python3-pandas python3-matplotlib fonts-nanum curl jq ripgrep \
 && rm -rf /var/lib/apt/lists/*

# Korean text in charts and reports: NanumSquareOTF Regular and Bold (SIL OFL 1.1, the license
# text travels with the files). fonts-nanum stays as the fallback for glyphs it lacks.
COPY fonts/ /usr/share/fonts/opentype/nanumsquare/
# A user-level rc file, so Debian's default rc file stays whole.
COPY matplotlibrc /etc/cma-desk/matplotlibrc
ENV MPLBACKEND=Agg \
    MPLCONFIGDIR=/tmp/mpl \
    MATPLOTLIBRC=/etc/cma-desk/matplotlibrc
