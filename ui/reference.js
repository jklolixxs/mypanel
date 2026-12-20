// SPDX-License-Identifier: GPL-3.0-only
// Derived from 1Panel (FIT2CLOUD) 0cbe8518, modified 2026-12-20 for mypanel.
// size.ts, ssl-domain.ts and monitor-export.ts. See NOTICE.md and LICENSE.
function formattedNumber(num        ) {
    return num.endsWith('.00') ? Number(num.slice(0, -3)) : Number(num);
}

const binarySizeUnitPower                                 = {
    B: 0,
    KiB: 1,
    MiB: 2,
    GiB: 3,
    TiB: 4,
};

export function convertBinarySize(size        , from                , to                , precision = 2)         {
    if (!size || from === to) {
        return size;
    }
    const bytes = size * Math.pow(1024, binarySizeUnitPower[from]);
    return formattedNumber((bytes / Math.pow(1024, binarySizeUnitPower[to])).toFixed(precision));
}

export function computeSize(size        )         {
    const num = 1024.0;
    if (size < num) return size + ' B';
    if (size < Math.pow(num, 2)) return formattedNumber((size / num).toFixed(2)) + ' KB';
    if (size < Math.pow(num, 3)) return formattedNumber((size / Math.pow(num, 2)).toFixed(2)) + ' MB';
    if (size < Math.pow(num, 4)) return formattedNumber((size / Math.pow(num, 3)).toFixed(2)) + ' GB';
    return formattedNumber((size / Math.pow(num, 4)).toFixed(2)) + ' TB';
}

export function computeSizeForDocker(size        )         {
    const num = 1024.0;
    if (size < num) return size + ' B';
    if (size < Math.pow(num, 2)) return formattedNumber((size / num).toFixed(2)) + ' KiB';
    if (size < Math.pow(num, 3)) return formattedNumber((size / Math.pow(num, 2)).toFixed(2)) + ' MiB';
    if (size < Math.pow(num, 4)) return formattedNumber((size / Math.pow(num, 3)).toFixed(2)) + ' GiB';
    return formattedNumber((size / Math.pow(num, 4)).toFixed(2)) + ' TiB';
}

export function normalizeDomain(value = '')         {
    let host = value.trim().toLowerCase();
    if (host.startsWith('[')) {
        host = host.slice(1, host.indexOf(']'));
    } else if ((host.match(/:/g) || []).length === 1) {
        host = host.replace(/:\d+$/, '');
    }
    host = host.replace(/\.$/, '');
    if (!host) return '';
    const wildcard = host.startsWith('*.');
    if (wildcard) {
        host = host.slice(2);
        if (!host || host.includes('*') || host.includes(':')) return '';
    }
    try {
        // Normalize only the hostname: browsers may reject wildcard URL hosts.
        const normalized = new URL(`http://${host.includes(':') ? `[${host}]` : host}`).hostname;
        return `${wildcard ? '*.' : ''}${normalized.replace(/^\[|\]$/g, '')}`;
    } catch {
        return '';
    }
}

export function domainMatches(pattern        , target        )          {
    pattern = normalizeDomain(pattern);
    target = normalizeDomain(target);
    if (!pattern || !target) return false;
    if (pattern === target) return true;
    if (!pattern.startsWith('*.') || target.includes(':') || /^\d+(\.\d+){3}$/.test(target)) return false;
    return target.endsWith(pattern.slice(1)) && target.split('.').length === pattern.split('.').length;
}

export function getCertificateDomains(ssl                    )           {
    return [
        ...new Set(
            [ssl.primaryDomain || '', ...(ssl.domains || '').split(/[,\s]+/)].map(normalizeDomain).filter(Boolean),
        ),
    ];
}

export function certificateDomainMismatch(domains          , ssl                     )          {
    if (!ssl) return false;
    const patterns = getCertificateDomains(ssl);
    const hosts = domains.map(normalizeDomain).filter(Boolean);
    if (!patterns.length || !hosts.length) return false;
    return hosts.some((host) => !patterns.some((pattern) => domainMatches(pattern, host)));
}

const formatCell = (cell     )         => {
    if (cell === null || cell === undefined) {
        return '';
    }
    if (cell instanceof Date) {
        // RFC3339 keeps the UTC offset so exported timestamps stay unambiguous across DST transitions
        return cell.toISOString();
    }
    return String(cell);
};

const isNumberCell = (cell     )          => typeof cell === 'number' && Number.isFinite(cell);

const csvEscape = (value        ) => {
    let sanitized = value;
    if (/^[\t\r\n＝＋－＠]/.test(sanitized) || (/^[=+\-@]/.test(sanitized) && Number.isNaN(Number(sanitized)))) {
        sanitized = `'${sanitized}`;
    }
    return /[",\n\r]/.test(sanitized) ? `"${sanitized.replace(/"/g, '""')}"` : sanitized;
};

export const csvLine = (cells       ) => cells.map((cell) => csvEscape(formatCell(cell))).join(',');

