"""Harbor installed-agent adapter for Aiden (the one Python file in this repo; Harbor is Python).

Run:  harbor run -d <dataset> -a bench.adapter.aiden_agent:Aiden -m anthropic/claude-haiku-5-5 --ae ANTHROPIC_API_KEY=...

How it works: `pnpm bundle` produces dist/aiden/ (one Node 24 bundle, no install step). install() puts Node
in the task container and configure() uploads the bundle. run() pipes the instruction on stdin (so a task's
`pkill -f` cannot match it), runs `aiden run --mode full` (the container is the sandbox), and writes the
ATIF trajectory that Harbor reads in populate_context_post_run().
"""
from __future__ import annotations

import json
import os
import shlex
import uuid
from pathlib import Path, PurePosixPath
from typing import override

from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.installed.node_install import nvm_node_install_snippet
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REMOTE_DIR = PurePosixPath("/installed-agent/aiden")
DEFAULT_BUNDLE = Path(os.environ.get("AIDEN_BUNDLE", Path(__file__).resolve().parents[2] / "dist" / "aiden"))
NODE_MAJOR = 24  # the bundle uses `node:` APIs and is built for node24


class Aiden(BaseInstalledAgent):
    capabilities = AgentCapabilities(atif=True)
    _TRAJECTORY = "trajectory.json"

    @staticmethod
    @override
    def name() -> str:
        return "aiden"

    @override
    def get_version_command(self) -> str | None:
        return f". ~/.nvm/nvm.sh; node {REMOTE_DIR}/aiden.mjs --help >/dev/null && echo 0.0.0"

    @override
    def parse_version(self, stdout: str) -> str:
        return stdout.strip().splitlines()[-1].strip()

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        # Task images are minimal: nvm's installer needs curl (found missing on the first real container run).
        await self.ensure_system_dependencies(environment, ("curl", "ca_certificates"))
        await self.exec_as_agent(
            environment,
            command="set -euo pipefail; " + nvm_node_install_snippet(NODE_MAJOR) + " && node --version",
        )

    @override
    async def configure(self, environment: BaseEnvironment) -> None:
        # The bundle changes with the code, so it is uploaded on every run, not baked into the image.
        if not (DEFAULT_BUNDLE / "aiden.mjs").exists():
            raise RuntimeError(f"{DEFAULT_BUNDLE}/aiden.mjs not found: run `pnpm bundle` first")
        await self.exec_as_root(environment, command=f"mkdir -p {REMOTE_DIR.as_posix()} && chmod 777 {REMOTE_DIR.as_posix()}")
        await environment.upload_dir(DEFAULT_BUNDLE, REMOTE_DIR.as_posix())

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        if not self.model_name or "/" not in self.model_name:
            raise ValueError("Model name must be in the format provider/model_name")
        provider, model_id = self.model_name.split("/", 1)
        if provider != "anthropic":
            raise ValueError(f"Aiden's adapter supports provider 'anthropic' for now, got {provider!r}")
        env = {}
        key = self._get_env("ANTHROPIC_API_KEY")
        if key:
            env["ANTHROPIC_API_KEY"] = key
        base_url = self._get_env("AIDEN_BASE_URL")
        if base_url:
            env["AIDEN_BASE_URL"] = base_url

        var = f"aiden_instruction_{uuid.uuid4().hex}"
        env_var = var.upper()
        env[env_var] = instruction
        logs = self.environment_logs_dir
        out = logs / "aiden.txt"
        traj = logs / self._TRAJECTORY
        flags = " ".join(
            [
                "--mode full",  # the task container is the sandbox
                f"--model {shlex.quote(model_id)}",
                f"--data-dir {shlex.quote((logs / 'aiden-home').as_posix())}",
                f"--atif {shlex.quote(traj.as_posix())}",
                "--no-snapshots",  # task folders can be large; the container is disposable
                f"--max-cost {shlex.quote(str(self._extra('max_cost', 5)))}",
                f"--max-minutes {shlex.quote(str(self._extra('max_minutes', 60)))}",
                f"--thinking {shlex.quote(str(self._extra('thinking', 'off')))}",
            ]
        )
        await self.exec_as_agent(
            environment,
            command=(
                f'{var}="${env_var}"; unset {env_var}; '
                ". ~/.nvm/nvm.sh; "
                f"mkdir -p {shlex.quote(logs.as_posix())} && "
                f'printf "%s" "${var}" | node {REMOTE_DIR.as_posix()}/aiden.mjs run {flags} > {shlex.quote(out.as_posix())} 2>&1; '
                f'status=$?; if [ "$status" != 0 ]; then tail -c 4096 {shlex.quote(out.as_posix())} >&2; fi; exit "$status"'
            ),
            env=env,
        )

    def _extra(self, name: str, default):
        return (self._kwargs.get(name) if hasattr(self, "_kwargs") and self._kwargs else None) or default

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        path = self.logs_dir / self._TRAJECTORY
        if not path.exists():
            return
        try:
            data = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            return
        m = data.get("final_metrics") or {}
        context.n_input_tokens = m.get("total_prompt_tokens")
        context.n_output_tokens = m.get("total_completion_tokens")
        context.n_cache_tokens = m.get("total_cached_tokens")
        context.cost_usd = m.get("total_cost_usd")
