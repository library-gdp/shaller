FROM buildpack-deps:bookworm-scm@sha256:f72a59dae9cb6862c944362ab93ec2d99cda8d2b8dbbabfb4b0b8a2ae832ebae

# Jenkins runs the container as the agent UID. OpenSSH needs a matching passwd entry.
ARG AGENT_UID
RUN getent passwd "$AGENT_UID" >/dev/null || \
    useradd --uid "$AGENT_UID" --no-create-home --no-log-init jenkins
USER ${AGENT_UID}
