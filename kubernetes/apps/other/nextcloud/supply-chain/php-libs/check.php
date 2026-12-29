<?php
// What the six libraries make of fixed input, one line each.
require '/usr/src/nextcloud/3rdparty/autoload.php';
use Symfony\Component\{HttpFoundation as H, Mime, Mailer, Routing as R, DomCrawler\Crawler};
$out = fn ($k, $v) => print("$k " . json_encode($v, JSON_UNESCAPED_SLASHES) . "\n");
$routes = new R\RouteCollection();
$routes->add('files', new R\Route('/apps/files/{view}/{id}', ['view' => 'all', 'id' => null], ['id' => '\d+']));
$routes->add('dav', new R\Route('/remote.php/{path}', [], ['path' => '.+'], [], '', [], ['PUT']));
$ctx = new R\RequestContext('/index.php', 'GET', 'cloud.test', 'https');
$out('route', (new R\Matcher\UrlMatcher($routes, $ctx))->match('/apps/files/all/42'));
$ctx2 = clone $ctx; $ctx2->setMethod('PUT');
$out('route put', (new R\Matcher\CompiledUrlMatcher((new R\Matcher\Dumper\CompiledUrlMatcherDumper($routes))->getCompiledRoutes(), $ctx2))->match('/remote.php/dav/a b/c'));
$out('url', (new R\Generator\UrlGenerator($routes, $ctx))->generate('files', ['view' => 'recent', 'id' => 7, 'q' => 'a b&c'], R\Generator\UrlGeneratorInterface::ABSOLUTE_URL));
$rq = H\Request::create('https://cloud.test/index.php/s/x?a[]=1&b=2', 'POST', ['c' => 'd'], ['e' => 'f'], [], ['HTTP_ACCEPT_LANGUAGE' => 'en-AU,de;q=0.5']);
$out('request', [$rq->getUri(), $rq->getMethod(), $rq->query->all(), $rq->request->all(), $rq->getLanguages(), $rq->getClientIp()]);
$out('ip', [H\IpUtils::checkIp('10.1.2.3', '10.0.0.0/8'), H\IpUtils::checkIp('2001:db8::1', '2001:db8::/32'), H\IpUtils::anonymize('10.1.2.3')]);
$rs = new H\Response('body', 200, ['Content-Type' => 'text/plain', 'Date' => 'Wed, 30 Dec 2026 00:00:00 GMT']); $rs->headers->setCookie(H\Cookie::create('n', 'v', 0, '/', null, true));
$out('response', (string) $rs);
$out('disposition', H\HeaderUtils::makeDisposition('attachment', "Fö ö.pdf", 'Fo o.pdf'));
$mail = (new Mime\Email())->from(new Mime\Address('a@e.test', 'Ä B'))->to('b@e.test')->subject('Grüße')->text("Hi\nthere")->html('<p>Hi</p>')->attach('data', 'a.txt', 'text/plain')->date(new DateTimeImmutable('2026-12-30T00:00:00Z'));
$mail->getHeaders()->addIdHeader('Message-ID', 'x@e.test');
$out('mail', preg_replace('/(boundary=|--)[\w-]{6,}/', '$1B', $mail->toString()));
$sent = (new Mailer\Transport\NullTransport())->send($mail);
$out('sent', [$sent->getEnvelope()->getSender()->toString(), count($sent->getEnvelope()->getRecipients())]);
foreach (['smtp://u:p@mail.test:587', 'smtps://mail.test', 'sendmail://default'] as $dsn) $out('transport', (string) Mailer\Transport::fromDsn($dsn));
if (class_exists(Crawler::class)) { $c = new Crawler('<html><head><meta property="og:title" content="T &amp; t"></head><body><a href="/x">l</a></body></html>', 'https://e.test/'); $out('crawler', [$c->filterXPath('//meta')->attr('content'), $c->filterXPath('//a')->link()->getUri()]); }
$h = GuzzleHttp\HandlerStack::create(new GuzzleHttp\Handler\MockHandler([new GuzzleHttp\Psr7\Response(302, ['Location' => 'https://e.test/b']), new GuzzleHttp\Psr7\Response(200, [], '{"ok":1}')]));
$r = (new GuzzleHttp\Client(['handler' => $h]))->request('GET', 'https://e.test/a', ['headers' => ['X' => 'y'], 'allow_redirects' => ['track_redirects' => true]]);
$out('guzzle', [$r->getStatusCode(), (string) $r->getBody(), $r->getHeader('X-Guzzle-Redirect-History')]);
