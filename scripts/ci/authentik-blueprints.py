#!/usr/bin/env python3
"""Keep Authentik blueprints to apps, their login settings and who can use them.

A blueprint can change anything in Authentik: admins, login flows, MFA. The
ones here only need to add logins for apps, so this check fails on the rest.
Merging is the approval, so a blueprint that does more must stand out.

Usage: authentik-blueprints.py <rendered-dir> [exceptions-file]
  <rendered-dir> comes from render-apps.sh. Every blueprint mounted into an
  Authentik pod is read from there, so chart values are covered too.

Fails on:
  - a model, entry key or attribute that isn't on the lists below
  - an application nobody is bound to (Authentik then lets EVERY user in)
  - a binding on anything but an application in the same blueprint
  - a client secret written into the blueprint instead of read with !Env
  - a redirect URL that isn't strict https on our own domain
  - a scope that gives an app access to Authentik's own API
  - a path that skips the login, unless it's one fixed file
  - a blueprint that isn't a ConfigMap in this repo (Secret, OCI, volume)

On purpose anyway? Add a line to the exceptions file (default:
scripts/ci/authentik-blueprint-exceptions.txt):
  <configmap>/<key> <model> <reason>
That model in that blueprint is then not checked, and the report says so.

Needs: python3, PyYAML.
"""
import re
import sys
from pathlib import Path

import yaml

DOMAIN = "jupitertech.net"
APP, BINDING = "authentik_core.application", "authentik_policies.policybinding"
OAUTH, PROXY = "authentik_providers_oauth2.oauth2provider", "authentik_providers_proxy.proxyprovider"
OUTPOST = "authentik_outposts.outpost"
FLOWS = {"authorization_flow", "invalidation_flow"}
ATTRS = {
    APP: {"name", "slug", "group", "provider", "meta_launch_url", "meta_icon", "meta_description",
          "meta_publisher", "open_in_new_tab", "policy_engine_mode"},
    BINDING: {"target", "order", "group", "enabled"},
    OAUTH: FLOWS | {"name", "client_type", "client_id", "client_secret", "grant_types", "redirect_uris",
                    "signing_key", "property_mappings", "sub_mode", "issuer_mode",
                    "include_claims_in_id_token", "access_code_validity", "access_token_validity",
                    "refresh_token_validity"},
    PROXY: FLOWS | {"name", "mode", "external_host", "internal_host", "skip_path_regex",
                    "access_token_validity"},
    OUTPOST: {"managed", "providers"},
}
ENTRY_KEYS = {"model", "id", "identifiers", "attrs", "state"}
STATES = {"present", "created", "must_created"}
GRANTS = {"authorization_code", "refresh_token"}
SCOPES = {f"goauthentik.io/providers/oauth2/scope-{s}"
          for s in ("openid", "email", "profile", "entitlements", "offline_access")}
FIND = {  # attribute -> the only thing it may look up
    "authorization_flow": ("authentik_flows.flow", "slug", {
        "default-provider-authorization-implicit-consent", "default-provider-authorization-explicit-consent"}),
    "invalidation_flow": ("authentik_flows.flow", "slug", {"default-provider-invalidation-flow"}),
    "signing_key": ("authentik_crypto.certificatekeypair", "name", {"authentik Self-signed Certificate"}),
}
EMBEDDED = "goauthentik.io/outposts/embedded"


class Tag:
    """A custom YAML tag (!Find, !KeyOf, !Env, ...), kept as is."""

    def __init__(self, name, value):
        self.name, self.value = name, value

    def __repr__(self):
        return f"!{self.name} {self.value}"


class Loader(yaml.SafeLoader):
    pass


def _tag(loader, suffix, node):
    if isinstance(node, yaml.ScalarNode):
        value = node.value
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node, deep=True)
    else:
        value = loader.construct_mapping(node, deep=True)
    return Tag(suffix, value)


Loader.add_multi_constructor("!", _tag)


def is_find(v, model, field, allowed):
    return (isinstance(v, Tag) and v.name == "Find" and isinstance(v.value, list) and len(v.value) == 2
            and v.value[0] == model and isinstance(v.value[1], list) and len(v.value[1]) == 2
            and v.value[1][0] == field and isinstance(v.value[1][1], str)
            and (allowed is None or v.value[1][1] in allowed))


def is_keyof(v, ids):
    return isinstance(v, Tag) and v.name == "KeyOf" and v.value in ids


def ours(url):
    return isinstance(url, str) and re.fullmatch(
        rf"https://(?:[a-z0-9-]+\.)*{re.escape(DOMAIN)}(?:/[^\s*\\]*)?", url) is not None


def check_entry(model, values, ids):
    """Yield what is wrong with one entry. `ids`: model -> its ids in this file."""
    if extra := sorted(set(values) - ATTRS[model]):
        yield f"sets {', '.join(extra)}, which isn't on the allowed list"
    for key, (m, field, allowed) in FIND.items():
        if key in values and not is_find(values[key], m, field, allowed):
            yield f"{key} is {values[key]!r}, not one of Authentik's defaults"
    providers = ids[OAUTH] | ids[PROXY]
    if model == APP:
        if not is_keyof(values.get("provider"), providers):
            yield "provider must be a !KeyOf to a provider in this blueprint"
        if values.get("policy_engine_mode", "any") not in ("any", "all"):
            yield "policy_engine_mode must be any or all"
    elif model == BINDING:
        if not is_keyof(values.get("target"), ids[APP]):
            yield "binds to something other than an application in this blueprint"
        if not is_find(values.get("group"), "authentik_core.group", "name", None):
            yield "needs a group, looked up by name with !Find"
        if values.get("enabled", True) is not True:
            yield "is not enabled"
    elif model == OAUTH:
        secret = values.get("client_secret")
        if not (isinstance(secret, Tag) and secret.name == "Env" and isinstance(secret.value, str)):
            yield "client_secret must be read with !Env NAME, without a default"
        if values.get("client_type") != "confidential":
            yield "client_type must be confidential"
        grants = values.get("grant_types")
        if not isinstance(grants, list) or not grants or not all(isinstance(g, str) and g in GRANTS for g in grants):
            yield f"grant_types must be listed, from: {', '.join(sorted(GRANTS))}"
        uris = values.get("redirect_uris")
        if not isinstance(uris, list) or not uris:
            yield "redirect_uris must be listed (Authentik otherwise trusts the first one it sees)"
        else:
            for u in uris:
                if not isinstance(u, dict) or u.get("matching_mode") != "strict" or not ours(u.get("url")):
                    yield f"redirect URL {u!r} must be strict and https on {DOMAIN}"
        maps = values.get("property_mappings")
        if not isinstance(maps, list):
            yield "property_mappings must be a list"
        else:
            for m in maps:
                if not is_find(m, "authentik_providers_oauth2.scopemapping", "managed", SCOPES):
                    yield f"scope {m!r} isn't on the allowed list"
    elif model == PROXY:
        if not ours(values.get("external_host")):
            yield f"external_host must be https on {DOMAIN}"
        skip = values.get("skip_path_regex") or ""
        for line in skip.split("\n") if isinstance(skip, str) else [repr(skip)]:
            # One fixed file per line: literals, \. and optional (-...)? parts.
            if line and not re.fullmatch(
                    r"\^/(?:[A-Za-z0-9_/-]|\\\.|\((?:\?:)?-(?:[a-z0-9-]|\[0-9\]\+)+\)\?)+\$", line):
                yield f"skip_path_regex {line!r} may let more than one file skip the login"
    elif model == OUTPOST:
        if values.get("managed") != EMBEDDED:
            yield "only the embedded outpost may be changed"
        listed = values.get("providers")
        if not isinstance(listed, list) or not all(is_keyof(p, ids[PROXY]) for p in listed):
            yield "providers must be !KeyOf proxy providers in this blueprint"


def check_blueprint(name, text, exceptions):
    """Return (problems, notes) for one blueprint file."""
    problems, notes = [], []
    try:
        docs = list(yaml.load_all(text, Loader=Loader))
    except (yaml.YAMLError, ValueError) as e:
        return [f"{name}: can't be read as YAML ({str(e).splitlines()[0]})"], notes
    if len(docs) != 1 or not isinstance(docs[0], dict) or not isinstance(docs[0].get("entries"), list):
        return [f"{name}: must be one document with a list of entries"], notes
    if extra := sorted(map(str, set(docs[0]) - {"version", "metadata", "entries"})):
        problems.append(f"{name}: top-level {', '.join(extra)} isn't allowed")
    entries = docs[0]["entries"]
    ids = {m: {e.get("id") for e in entries if isinstance(e, dict) and e.get("model") == m
               and isinstance(e.get("id"), str)} for m in ATTRS}
    bound = set()
    for n, e in enumerate(entries, 1):
        model = e.get("model") if isinstance(e, dict) else None
        where = f"{name}: entry {n} ({model})"
        if not isinstance(model, str):
            problems.append(f"{where} has no plain model")
            continue
        if reason := exceptions.get((name, model)):
            notes.append(f"{where} not checked, listed as an exception: {reason}")
            continue
        if model not in ATTRS:
            problems.append(f"{where} isn't an app, its login settings or who can use it")
            continue
        if extra := sorted(map(str, set(e) - ENTRY_KEYS)):
            problems.append(f"{where} uses {', '.join(extra)}, which isn't allowed")
        if e.get("state", "present") not in STATES:
            problems.append(f"{where} has state {e['state']!r}: remove things by hand, not from a blueprint")
        parts = [e.get(k, {}) for k in ("identifiers", "attrs")]
        if not all(isinstance(p, dict) and all(isinstance(k, str) for k in p) for p in parts):
            problems.append(f"{where} needs plain identifiers and attrs")
            continue
        # The same key in both could show one value here and apply the other.
        if both := sorted(set(parts[0]) & set(parts[1])):
            problems.append(f"{where} sets {', '.join(both)} twice")
        values = {**parts[0], **parts[1]}
        found = [f"{where} {p}" for p in check_entry(model, values, ids)]
        problems += found
        if model == BINDING and not found:
            bound.add(values["target"].value)
    for n, e in enumerate(entries, 1):
        if isinstance(e, dict) and e.get("model") == APP and (name, APP) not in exceptions \
                and e.get("id") not in bound:
            problems.append(f"{name}: entry {n} ({APP}) has no group bound to it, so every user could open it")
    return problems, notes


def pod_specs(objs):
    for o in objs:
        spec = o.get("spec") or {}
        if o.get("kind") == "CronJob":
            spec = (spec.get("jobTemplate") or {}).get("spec") or {}
        pod = spec if o.get("kind") == "Pod" else (spec.get("template") or {}).get("spec")
        if isinstance(pod, dict):
            yield o, pod


def main():
    if len(sys.argv) not in (2, 3):
        sys.exit("usage: authentik-blueprints.py <rendered-dir> [exceptions-file]")
    exc_file = Path(sys.argv[2]) if len(sys.argv) == 3 else \
        Path(__file__).with_name("authentik-blueprint-exceptions.txt")
    exceptions, problems, notes, used = {}, [], [], set()
    for n, line in enumerate(exc_file.read_text().splitlines() if exc_file.exists() else [], 1):
        if line.strip() and not line.lstrip().startswith("#"):
            f = line.split(None, 2)
            if len(f) < 3:
                problems.append(f"{exc_file.name} line {n}: needs <configmap>/<key> <model> <reason>")
            else:
                exceptions[(f[0], f[1])] = f[2]

    rendered = Path(sys.argv[1]) / "authentik.yaml"
    if not rendered.exists() or not rendered.stat().st_size:
        sys.exit(f"::error title=Authentik blueprints::{rendered} is missing, so nothing could be checked")
    objs = [o for o in yaml.safe_load_all(rendered.read_text()) if isinstance(o, dict)]
    maps = {o["metadata"]["name"]: o for o in objs if o.get("kind") == "ConfigMap"}

    mounted = set()
    pods = 0
    for o, pod in pod_specs(objs):
        who = f"{o['kind']}/{o['metadata']['name']}"
        vols = {v["name"]: v for v in pod.get("volumes") or []}
        for c in (pod.get("containers") or []) + (pod.get("initContainers") or []):
            pods += any(n in str(c.get("image")) for n in ("goauthentik", "patched/authentik-server"))
            for e in c.get("env") or []:
                if str(e.get("name", "")).upper().startswith("AUTHENTIK_BLUEPRINTS"):
                    problems.append(f"{who} sets {e['name']}: blueprints must come from the mounted ConfigMaps")
            for m in c.get("volumeMounts") or []:
                if not (m["mountPath"].rstrip("/") + "/").startswith("/blueprints/"):
                    continue
                v = vols.get(m["name"]) or {}
                cm = (v.get("configMap") or {}).get("name")
                if cm in maps:
                    mounted.add(cm)
                else:
                    problems.append(f"{who} mounts blueprints from {m['name']}, "
                                    "which isn't a ConfigMap in this repo, so it can't be checked")
    if not pods:
        problems.append("no Authentik pods in the rendered app: has the chart changed?")

    count = 0
    for cm in sorted(mounted):
        if maps[cm].get("binaryData"):
            problems.append(f"{cm}: binaryData can't be checked")
        for key, text in (maps[cm].get("data") or {}).items():
            count += 1
            name = f"{cm}/{key}"
            p, x = check_blueprint(name, text, exceptions)
            problems += p
            notes += x
            used |= {k for k in exceptions if k[0] == name}
    for k in sorted(set(exceptions) - used):
        problems.append(f"{exc_file.name}: {k[0]} isn't mounted, remove its line")

    for x in notes:
        print(f"::warning title=Authentik blueprint exception::{x}")
    for p in problems:
        print(f"::error title=Authentik blueprints::{p}")
    print(f"{count} blueprint(s) checked, {len(problems)} problem(s), {len(notes)} exception(s)")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
