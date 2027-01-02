#!/usr/bin/env python3
"""The canary test's rules, without a cluster: python3 scripts/ops/canary/test_canary.py"""
import unittest

import canary as c


class Rules(unittest.TestCase):
    def test_new_error_is_found_old_one_is_not(self):
        old = ["[2026-12-28 02:16:47.1][7][error][config] lost connection 15 to 10.0.0.1"]
        same = ["[2027-01-02 02:08:37.9][7][error][config] lost connection 99 to 10.0.0.7"]
        new = ["[2027-01-02 02:08:37.9][7][critical][main] assert failure"]
        self.assertEqual(c.new_log_patterns(same, old, {}, c.BAD_LOG), {})
        self.assertEqual(len(c.new_log_patterns(same + new, old, {}, c.BAD_LOG)), 1)
        self.assertEqual(len(c.new_log_patterns(same, [], {}, c.BAD_LOG)), 1)

    def test_known_errors_need_an_exact_reason(self):
        known = c.COMPONENTS["longhorn-manager"]["known"]
        wait = 'time="x" level=error msg="Failed to sync Longhorn backup" error="waiting for attachment backup-controller-backup-1 to be attached before"'
        self.assertEqual(c.new_log_patterns([wait], [], known, c.BAD_LOG), {})
        self.assertTrue(c.new_log_patterns(['level=error msg="Failed to sync Longhorn backup" error="no space left"'], [], known, c.BAD_LOG))

    def test_log_formats(self):
        for x in ('level=fatal msg="x"', "E0102 03:04:05.000 1 main.go:1] x", "panic: runtime error", "[7][critical][main] x"):
            self.assertTrue(c.BAD_LOG.search(x), x)
        for x in ("level=info msg=\"0 errors\"", "[7][info][upstream] error rate 0", "[7][warning][config] x"):
            self.assertFalse(c.BAD_LOG.search(x), x)

    def test_memory(self):
        # Tetragon, 29 Dec 2026: 874 MiB of 1 GiB just after the backups
        self.assertEqual(c.judge_memory(874 * 2**20, 2**30, None)[0], "FAIL")
        self.assertEqual(c.judge_memory(61e6, None, 51e6)[0], "ok")
        self.assertEqual(c.judge_memory(400e6, None, 51e6)[0], "FAIL")

    def test_cpu(self):
        self.assertEqual(c.judge_cpu(0.007, 0.004)[0], "ok")
        self.assertEqual(c.judge_cpu(0.5, 0.004)[0], "FAIL")

    def test_sites(self):
        self.assertEqual(c.differing_sites({"a": "200"}, {"a": "200"}), [])
        self.assertEqual(len(c.differing_sites({"a": "503"}, {"a": "200", "b": "200"})), 2)

    def test_quiet_time(self):
        self.assertEqual([m for m in (0, 21, 30, 38, 41, 47, 50) if not c.quiet_time(m)], [30, 38, 47])


if __name__ == "__main__":
    unittest.main()
