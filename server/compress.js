/**
 * gzip 响应压缩（基于标准 compression 模块）。
 *
 * 背景：书架首屏要加载约 1.15MB JS + 168KB CSS，裸传在托管网络下要好几秒；
 * 开启 gzip 后通常压到原来的 1/4 ~ 1/5。
 * 必须排除 SSE 流式响应，否则会被缓冲导致实时进度失效。
 */
import compression from 'compression';

export const gzipResponses = compression({
  threshold: 1024,
  level: 5,
  filter(req, res) {
    const ct = String(res.getHeader('Content-Type') || '');
    if (/text\/event-stream/i.test(ct)) return false;
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  },
});
