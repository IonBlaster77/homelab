<?php
// Replaces the libraries in /new/<vendor>/<name>/<version> in Nextcloud's
// 3rdparty/, and updates Composer's lists (class map, installed versions, lock).
error_reporting(E_ALL);
set_error_handler(function ($n, $m, $f, $l) { throw new ErrorException($m, 0, $n, $f, $l); });
$root = '/usr/src/nextcloud/3rdparty';
function files(string $d): array {
    $out = [];
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($d, FilesystemIterator::SKIP_DOTS)) as $f) $out[] = substr($f->getPathname(), strlen($d) + 1);
    sort($out);
    return $out;
}
$versions = []; $added = []; $removed = [];
foreach (glob('/new/*/*/*', GLOB_ONLYDIR) as $src) {
    [, , $vendor, $name, $version] = explode('/', $src);
    $pkg = "$vendor/$name"; $dst = "$root/$pkg";
    if (!is_dir($dst)) throw new Exception("$pkg isn't in 3rdparty");
    $versions[$pkg] = $version;
    $old = files($dst); $new = files($src); $other = [];
    foreach ($new as $f) {
        // Nextcloud leaves out tests and documents: take files it has, and new code.
        $code = str_ends_with($f, '.php') && !preg_match('#(^|/)(Tests?|tests|docs|vendor-bin|\.[^/]+)/|(^|/)\.#', $f);
        if (!in_array($f, $old, true)) {
            if (!$code) { $other[] = $f; continue; }
            $added[] = "$pkg/$f";
        }
        if (!is_dir(dirname("$dst/$f"))) mkdir(dirname("$dst/$f"), 0755, true);
        copy("$src/$f", "$dst/$f");
    }
    foreach (array_diff($old, $new) as $f) { unlink("$dst/$f"); $removed[] = "$pkg/$f"; }
    echo "$pkg $version: ", count($new) - count($other), " files; left out: ", implode(' ', $other), "\n";
}
echo 'new code files: ', implode(' ', $added), "\nno longer shipped: ", implode(' ', $removed), "\n";

// The class map is the only place PHP looks (classmap-authoritative).
foreach (['autoload_classmap.php' => '$vendorDir . \'/', 'autoload_static.php' => '__DIR__ . \'/..\' . \'/'] as $file => $prefix) {
    $p = "$root/composer/$file"; $lines = file($p);
    foreach ($removed as $f) $lines = array_filter($lines, fn ($l) => !str_contains($l, "$prefix$f'"));
    foreach ($added as $f) {
        $code = file_get_contents("$root/$f");
        if (!preg_match('/^namespace\s+([^;\s]+)/m', $code, $ns) || !preg_match('/^(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)/m', $code, $c)) { echo "no class in $f\n"; continue; }
        $entry = "        '" . str_replace('\\', '\\\\', "$ns[1]\\$c[1]") . "' => $prefix$f',\n";
        $dir = dirname($f); $at = null;
        foreach ($lines as $i => $l) if (str_contains($l, $prefix . explode('/', $f)[0] . '/' . explode('/', $f)[1] . '/')) $at = $i;
        if ($at === null) throw new Exception("no place for $f in $file");
        $lines[$at] .= $file === 'autoload_classmap.php' ? substr($entry, 4) : $entry;
    }
    file_put_contents($p, implode('', $lines));
}
$ref = [];
foreach (['composer/installed.json', 'composer.lock'] as $file) {
    $j = json_decode(file_get_contents("$root/$file")); $n = 0;
    foreach ($j->packages as $p) if (isset($versions[$p->name])) {
        $p->version = $versions[$p->name]; $n++;
        if (isset($p->version_normalized)) $p->version_normalized = ltrim($p->version, 'v') . '.0';
    }
    if ($n !== count($versions)) throw new Exception("$file: $n packages");
    file_put_contents("$root/$file", json_encode($j, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n");
}
$p = "$root/composer/installed.php"; $s = file_get_contents($p);
foreach ($versions as $pkg => $v) {
    $s = preg_replace("#('" . preg_quote($pkg) . "' => array\(\s*'pretty_version' => ')[^']+(',\s*'version' => ')[^']+'#", '${1}' . $v . '${2}' . ltrim($v, 'v') . ".0'", $s, -1, $n);
    if ($n !== 1) throw new Exception("installed.php: $pkg");
}
file_put_contents($p, $s);

// Every file parses, and every class in the map for these libraries loads.
foreach (array_keys($versions) as $pkg) foreach (files("$root/$pkg") as $f) if (str_ends_with($f, '.php')) {
    exec('php -l ' . escapeshellarg("$root/$pkg/$f") . ' 2>&1', $o, $rc);
    if ($rc) throw new Exception(implode("\n", $o));
}
foreach (require "$root/composer/autoload_classmap.php" as $c => $f) if (!is_file($f)) throw new Exception("class map: $c has no file");
echo "swapped\n";
