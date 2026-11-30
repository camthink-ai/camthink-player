importScripts('./decoder.js');
//Module.postRun
__ATPOSTRUN__.push(function () {
    postMessage({ 'function': 'loaded' });
});
var bInitFFmpeg = false;
var g_wasmAlready = false;
var m_imgFormat = 1;
var g_pix = 0;
var errorTimes = 0;
var FFMpegContextCreate = Module.cwrap('FFMpegContextCreate', 'number', ['number', 'number', 'number']);
var FFMpegContextDestroy = Module.cwrap('FFMpegContextDestroy', 'number', ['number']);
// Decode's second argument is a C pointer; cwrap's 'array' cannot be used here (it easily leads to "get data null")
var DecodePtr = Module.cwrap('Decode', 'number', ['number', 'number', 'number']);
var g_iChannelId = -1;
var frameInfo = {
    'pix': 0,
    'width': 0,
    'height': 0
};
var g_started = false;
var g_decodeDebugOnce = false;
function postDebug(data) {
    try {
        postMessage({ type: 'debug', data: data });
    } catch (e) {}
}

addEventListener('message', receiveMessage, false);
function wasmAlready() {
    g_wasmAlready = true;
}
function thread_callback(dataA, width, height) {
    let ylen = width * height;
    let uvlen = (width / 2) * (height / 2);
    let imgAddr = dataA;
    let y = new Uint8Array(Module.HEAPU8.subarray(imgAddr, imgAddr + ylen));
    let u = new Uint8Array(Module.HEAPU8.subarray(imgAddr + ylen, imgAddr + ylen + uvlen));
    let v = new Uint8Array(Module.HEAPU8.subarray(imgAddr + ylen + uvlen, imgAddr + ylen + uvlen + uvlen));
    let msg = {
        'type': 'render',
        'iChannelId': g_iChannelId,
        'data': {
            'width': width,
            'height': height,
            'imgData': {
                'y': y,
                'u': u,
                'v': v
            }
        }
    };
    postMessage(msg);
    return;
}

function close_processing(iChannelId) {
    FFMpegContextDestroy(iChannelId);
}
function call_ffMpegcontext(iChannelId, imgFormat, codetype) {
    console.log('iChannelId:' + iChannelId + '  ,Call FFMpegContextCreate ,imgFormat :' + imgFormat + ', codetype:' + codetype);
    var ret = FFMpegContextCreate(iChannelId, imgFormat, codetype);
    console.log('FFMpegContextCreate ret=' + ret);
    postDebug({ stage: 'create', iChannelId: iChannelId, a: iChannelId, b: imgFormat, codetype: codetype, ret: ret });
    return ret;
}
function Decoding(iChannelId, data, size) {
    if (!data || size <= 0) {
        console.log('Decoding skip: empty payload');
        return -1;
    }
    if (data.byteLength !== undefined && data.byteLength < size) {
        size = data.byteLength;
    }
    // this decoder.js does not export free(), but it does export av_malloc/av_free
    var ptr = Module._av_malloc(size);
    if (!ptr) {
        console.log('Decoding skip: malloc failed, size=' + size);
        return -1;
    }
    try {
        Module.HEAPU8.set(data, ptr);
        if (!g_decodeDebugOnce) {
            g_decodeDebugOnce = true;
            var preview = Module.HEAPU8.subarray(ptr, ptr + Math.min(16, size));
            console.log(
                'Decoding first packet: channel=' +
                    iChannelId +
                    ', size=' +
                    size +
                    ', head=' +
                    Array.from(preview)
                        .map(function (b) {
                            return ('0' + b.toString(16)).slice(-2);
                        })
                        .join(' ')
            );
        }
        var dret = DecodePtr(iChannelId, ptr, size);
        if (dret < 0) {
            postDebug({ stage: 'decode', iChannelId: iChannelId, size: size, ret: dret });
        }
        return dret;
    } finally {
        Module._av_free(ptr);
    }
}
function Reconnect() {
    var msg = {
        'type': 'reconnect',
        'iChannelId': g_iChannelId
    };
    postMessage(msg);
}
function receiveMessage(event) {
    var message = event.data;
    switch (message.type) {
        case 'start':
            g_pix = frameInfo.pix = message.width * message.height;
            frameInfo.width = message.width;
            frameInfo.height = message.height;
            g_started = true;
            break;
        case 'decode':
            if (!g_started || !g_wasmAlready) {
                postMessage({
                    'type': 'loading',
                    'iChannelId': g_iChannelId
                });
                return;
            }
            var iChannelId = message.iChannelId;
            if (!bInitFFmpeg) {
                g_iChannelId = iChannelId;
                // same as the original Milesight code: Create(width, height, codetype)
                call_ffMpegcontext(frameInfo.width, frameInfo.height, message.data.codetype);
                bInitFFmpeg = true;
            }
            if (bInitFFmpeg) {
                try {
                    var dret = Decoding(iChannelId, message.data.streamData, message.data.size);
                    if (!g_decodeDebugOnce) {
                        g_decodeDebugOnce = true;
                        postDebug({
                            stage: 'first-decode-called',
                            iChannelId: iChannelId,
                            size: message.data.size,
                            decodeRet: dret
                        });
                    }
                } catch (e) {
                    errorTimes++;
                    console.log('Decoding exception: ' + e);
                    postDebug({ stage: 'decode-exception', message: String(e) });
                    if (errorTimes > 5 && g_pix > 1280 * 720) {
                        postMessage({
                            'type': 'close',
                            'iChannelId': g_iChannelId,
                            'data': null
                        });
                    }
                }
            }
            break;
        case 'close':
            if (g_iChannelId >= 0) close_processing(g_iChannelId);
            close();
            break;
    }
    return;
}
