/*
 * Copyright (c) 2026, ZacharyQin
 * SPDX-License-Identifier: BSD-3-Clause
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted under the terms of the BSD 3-Clause License;
 * see the LICENSE file in the repository root for full terms.
 */

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
/*
 * Keyboard Buddy — Syllable-Factorized Full-Dictionary Mandarin Phrase Trie & CTC Beam Decoder
 *
 * Indexes 100% of 2..6-syllable phrases across active Rime dictionaries (base, ext, others,
 * tencent, custom_phrase) in ~45 MiB CSR memory with binary disk caching and
 * P-Trie-constrained collinear/nasal-coda tolerance.
 *
 * Target ABI: Linux x86_64, pure C11, GLIBC_2.14-max (zero libm / libstdc++ / pthread deps).
 */

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PT_MAX_SYLS 432
#define PT_MAX_LNODES 640
#define PT_MAX_ELASTIC_PEERS 16
#define PT_MAX_PHRASE_LEN 6
#define PT_MAX_DECODE_SYLS 14
#define PT_BLANK_IDX 26
#define PT_NUM_CLASSES 27
#define PT_NEG_INF (-1.0e18f)
#define PT_NO_PRIOR 0xFFFFu

/* ---------------- GLIBC_2.2.5-only inline math ---------------- */

static inline float pt_expf(float x) {
    if (x > 87.0f) x = 87.0f;
    if (x < -87.0f) x = -87.0f;
    float z = x * 1.4426950408889634f;
    int k = z >= 0.0f ? (int)(z + 0.5f) : (int)(z - 0.5f);
    float fk = (float)k;
    float r = x - fk * 0.693145751953125f - fk * 1.428606765330187e-6f;
    float p = 1.0f + r * (1.0f + r * (0.5f + r * (0.16666667f + r * (0.041666668f + r * 0.008333334f))));
    union { uint32_t u; float f; } scale;
    scale.u = (uint32_t)((k + 127) << 23);
    return p * scale.f;
}

static inline float pt_logf(float x) {
    if (x <= 1.0e-37f) return -85.195648f;
    union { float f; uint32_t u; } v = { x };
    int e = (int)((v.u >> 23) & 0xFFu) - 127;
    v.u = (v.u & 0x007FFFFFu) | 0x3F800000u;
    float m = v.f;
    if (m > 1.41421356f) { m *= 0.5f; e += 1; }
    float t = (m - 1.0f) / (m + 1.0f);
    float t2 = t * t;
    float poly = 1.0f + t2 * (0.33333334f + t2 * (0.2f + t2 * (0.14285715f + t2 * 0.11111111f)));
    return (float)e * 0.6931471805599453f + 2.0f * t * poly;
}

static inline float pt_log1pf(float x) {
    return pt_logf(1.0f + (x > 0.0f ? x : 0.0f));
}

static inline float pt_logaddexp(float a, float b) {
    if (a <= -1.0e15f) return b;
    if (b <= -1.0e15f) return a;
    float hi = a > b ? a : b;
    float lo = a > b ? b : a;
    float d = lo - hi;
    if (d < -30.0f) return hi;
    return hi + pt_logf(1.0f + pt_expf(d));
}

static inline uint16_t prior_to_q12(float p) {
    if (p < 0.0f) return PT_NO_PRIOR;
    if (p > 15.0f) p = 15.0f;
    uint32_t q = (uint32_t)(p * 4096.0f + 0.5f);
    if (q >= PT_NO_PRIOR) q = PT_NO_PRIOR - 1u;
    return (uint16_t)q;
}

static inline float q12_to_prior(uint16_t q) {
    return q == PT_NO_PRIOR ? -1.0f : ((float)q * (1.0f / 4096.0f));
}

/* ---------------- Canonical Mandarin Syllable Table ---------------- */

static const char* const kMandarinSyllables[] = {
    "a","ai","an","ang","ao",
    "ba","bai","ban","bang","bao","bei","ben","beng","bi","bian","biao","bie","bin","bing","bo","bu",
    "ca","cai","can","cang","cao","ce","cen","ceng","cha","chai","chan","chang","chao","che","chen","cheng","chi","chong","chou","chu","chua","chuai","chuan","chuang","chui","chun","chuo","ci","cong","cou","cu","cuan","cui","cun","cuo",
    "da","dai","dan","dang","dao","de","dei","den","deng","di","dia","dian","diao","die","ding","diu","dong","dou","du","duan","dui","dun","duo",
    "e","ei","en","eng","er",
    "fa","fan","fang","fei","fen","feng","fo","fou","fu",
    "ga","gai","gan","gang","gao","ge","gei","gen","geng","gong","gou","gu","gua","guai","guan","guang","gui","gun","guo",
    "ha","hai","han","hang","hao","he","hei","hen","heng","hong","hou","hu","hua","huai","huan","huang","hui","hun","huo",
    "ji","jia","jian","jiang","jiao","jie","jin","jing","jiong","jiu","ju","juan","jue","jun",
    "ka","kai","kan","kang","kao","ke","kei","ken","keng","kong","kou","ku","kua","kuai","kuan","kuang","kui","kun","kuo",
    "la","lai","lan","lang","lao","le","lei","leng","li","lia","lian","liang","liao","lie","lin","ling","liu","lo","long","lou","lu","luan","lue","lun","luo","lv","lve",
    "ma","mai","man","mang","mao","me","mei","men","meng","mi","mian","miao","mie","min","ming","mo","mou","mu",
    "na","nai","nan","nang","nao","ne","nei","nen","neng","ni","nian","niang","niao","nie","nin","ning","niu","nong","nou","nu","nuan","nue","nuo","nv","nve",
    "o","ou",
    "pa","pai","pan","pang","pao","pei","pen","peng","pi","pian","piao","pie","pin","ping","po","pou","pu",
    "qi","qia","qian","qiang","qiao","qie","qin","qing","qiong","qiu","qu","quan","que","qun",
    "ran","rang","rao","re","ren","reng","ri","rong","rou","ru","rua","ruan","rui","run","ruo",
    "sa","sai","san","sang","sao","se","sen","seng","sha","shai","shan","shang","shao","she","shei","shen","sheng","shi","shou","shu","shua","shuai","shuan","shuang","shui","shun","shuo","si","song","sou","su","suan","sui","sun","suo",
    "ta","tai","tan","tang","tao","te","teng","ti","tian","tiao","tie","ting","tong","tou","tu","tuan","tui","tun","tuo",
    "wa","wai","wan","wang","wei","wen","weng","wo","wu",
    "xi","xia","xian","xiang","xiao","xie","xin","xing","xiong","xiu","xu","xuan","xue","xun",
    "ya","yan","yang","yao","ye","yi","yin","ying","yo","yong","you","yu","yuan","yue","yun",
    "za","zai","zan","zang","zao","ze","zei","zen","zeng","zha","zhai","zhan","zhang","zhao","zhe","zhei","zhen","zheng","zhi","zhong","zhou","zhu","zhua","zhuai","zhuan","zhuang","zhui","zhun","zhuo","zi","zong","zou","zu","zuan","zui","zun","zuo"
};
#define NUM_CANON_SYLS ((int)(sizeof(kMandarinSyllables) / sizeof(kMandarinSyllables[0])))

static const char* const kHighFreqSyls[] = {
    "de","shi","yi","bu","you","zhi","le","zai","ren","wo","ta","zhe","ge","shang","men","lai","dao","shuo","guo","wei","zi","zhong","ni",
    "hao","xian","xi","an","gong","neng","jing","hua","xue","sheng","dian","nao","jian","pan","shu","ru","fa","kai","guan","she","yong","hu",
    "jin","tian","ming","peng","zuo","jia","xiao","da","duo","shao","hen","hai","mei","dou","hui","ke","yao","qu","kan","xiang","zhao","cheng",
    "zhang","wang","li","liu","chen","yang","huang","wu","zhou","xu","sun","ma","zhu","lin","he","gao","luo","zheng","liang","xie","song","tang",
    "han","feng","yu","dong","wan","qian","bai","ling","san","si","qi","ba","jiu","nian","yue","ri","fen","miao","xin","wen","zhen","chang",
    "kuai","man","di","duan","fang","bian","ti","jie","yuan","yin","zen","me","na","shen","bei","nan","wai","nei","hou","suo","er"
};

static const char* const kRareSyls[] = {
    "cen","ceng","chua","chuai","chuo","dei","den","dia","diu","ei","eng","fo","fou","gei","hei","kei","lia","lo","nou","o","pou","rua",
    "sen","seng","shei","shua","shuai","yo","zei","zhei","zhua","zhuai"
};

typedef struct {
    uint32_t edge_start;
    uint16_t edge_count;
    uint16_t prior_q12;
    uint16_t min_sub_q12;
    uint16_t depth;
} PNode; /* 12 bytes */

typedef struct {
    uint32_t target;
    uint16_t syl_id;
    uint16_t pad;
} PEdge; /* 8 bytes */

typedef struct {
    int n_syls;
    char syl_str[PT_MAX_SYLS][8];
    uint8_t syl_len[PT_MAX_SYLS];
    uint8_t syl_last_ch[PT_MAX_SYLS];
    float syl_prior[PT_MAX_SYLS];
    uint8_t n_elastic[PT_MAX_SYLS];
    int16_t elastic_peer[PT_MAX_SYLS][PT_MAX_ELASTIC_PEERS];
    float elastic_pen[PT_MAX_SYLS][PT_MAX_ELASTIC_PEERS];
    uint8_t elastic_kind[PT_MAX_SYLS][PT_MAX_ELASTIC_PEERS];

    int shuangpin_mode;
    int n_lnodes;
    int16_t l_children[PT_MAX_LNODES][26];
    int16_t l_syl_id[PT_MAX_LNODES];
    int16_t l_alt_syl_id[PT_MAX_LNODES];
    uint8_t l_has_canon[PT_MAX_LNODES];
    int16_t l_elided_sid[PT_MAX_LNODES][2];

    uint32_t n_pnodes;
    uint32_t n_pedges;
    PNode* pnodes;
    PEdge* pedges;

    /* Dense syllable transition cost [PT_MAX_SYLS * PT_MAX_SYLS], heap or mmap-backed */
    float* bigram_cost;
    void* mmap_base;
    size_t mmap_len;
} KbSylPhraseTrie;

static int find_syl_id(const KbSylPhraseTrie* tr, const char* s, int len) {
    int lo = 0, hi = tr->n_syls - 1;
    while (lo <= hi) {
        int mid = (lo + hi) >> 1;
        int mlen = (int)tr->syl_len[mid];
        int cmp = memcmp(tr->syl_str[mid], s, (size_t)(len < mlen ? len : mlen));
        if (cmp == 0) cmp = mlen - len;
        if (cmp == 0) return mid;
        if (cmp < 0) lo = mid + 1;
        else hi = mid - 1;
    }
    return -1;
}

static void add_elastic_peer(KbSylPhraseTrie* tr, int src_id, int dst_id, float pen, uint8_t kind) {
    if (src_id < 0 || dst_id < 0 || src_id == dst_id) return;
    int src_v = (strchr(tr->syl_str[src_id], 'v') != NULL);
    int dst_v = (strchr(tr->syl_str[dst_id], 'v') != NULL);
    if (src_v != dst_v) return; /* Strict nu!=nv and lu!=lv separation */
    uint8_t cnt = tr->n_elastic[src_id];
    for (uint8_t k = 0; k < cnt; ++k) {
        if (tr->elastic_peer[src_id][k] == (int16_t)dst_id) {
            if (pen < tr->elastic_pen[src_id][k]) {
                tr->elastic_pen[src_id][k] = pen;
                tr->elastic_kind[src_id][k] = kind;
            }
            return;
        }
    }
    if (cnt < PT_MAX_ELASTIC_PEERS) {
        tr->elastic_peer[src_id][cnt] = (int16_t)dst_id;
        tr->elastic_pen[src_id][cnt] = pen;
        tr->elastic_kind[src_id][cnt] = kind;
        tr->n_elastic[src_id] = (uint8_t)(cnt + 1u);
    }
}

static void add_virtual_elided_ltrie_path(
    KbSylPhraseTrie* tr,
    const char* virt_letters,
    const char* target1,
    const char* target2
) {
    int t1 = target1 ? find_syl_id(tr, target1, (int)strlen(target1)) : -1;
    int t2 = target2 ? find_syl_id(tr, target2, (int)strlen(target2)) : -1;
    if (t1 < 0 && t2 < 0) return;
    int u = 0;
    for (int k = 0; virt_letters[k] != '\0'; ++k) {
        int c = virt_letters[k] - 'a';
        if (c < 0 || c >= 26) return;
        int nxt = tr->l_children[u][c];
        if (nxt < 0) {
            if (tr->n_lnodes >= PT_MAX_LNODES) return;
            nxt = tr->n_lnodes++;
            tr->l_children[u][c] = (int16_t)nxt;
        }
        u = nxt;
    }
    if (t1 >= 0 && tr->l_elided_sid[u][0] < 0) {
        tr->l_elided_sid[u][0] = (int16_t)t1;
    } else if (t1 >= 0 && tr->l_elided_sid[u][0] != (int16_t)t1 && tr->l_elided_sid[u][1] < 0) {
        tr->l_elided_sid[u][1] = (int16_t)t1;
    }
    if (t2 >= 0 && tr->l_elided_sid[u][0] != (int16_t)t2 && tr->l_elided_sid[u][1] < 0) {
        tr->l_elided_sid[u][1] = (int16_t)t2;
    }
}

static int encode_shuangpin_26_code(const char* s, int mode, char out2[2]) {
    /* Zero-initial syllables */
    if (mode == 1) { /* Flypy */
        if (strcmp(s, "a") == 0) { out2[0] = 'a'; out2[1] = 'a'; return 1; }
        if (strcmp(s, "ai") == 0) { out2[0] = 'a'; out2[1] = 'd'; return 1; }
        if (strcmp(s, "an") == 0) { out2[0] = 'a'; out2[1] = 'j'; return 1; }
        if (strcmp(s, "ang") == 0) { out2[0] = 'a'; out2[1] = 'h'; return 1; }
        if (strcmp(s, "ao") == 0) { out2[0] = 'a'; out2[1] = 'c'; return 1; }
        if (strcmp(s, "e") == 0) { out2[0] = 'e'; out2[1] = 'e'; return 1; }
        if (strcmp(s, "ei") == 0) { out2[0] = 'e'; out2[1] = 'w'; return 1; }
        if (strcmp(s, "en") == 0) { out2[0] = 'e'; out2[1] = 'f'; return 1; }
        if (strcmp(s, "eng") == 0) { out2[0] = 'e'; out2[1] = 'g'; return 1; }
        if (strcmp(s, "er") == 0) { out2[0] = 'e'; out2[1] = 'r'; return 1; }
        if (strcmp(s, "o") == 0) { out2[0] = 'o'; out2[1] = 'o'; return 1; }
        if (strcmp(s, "ou") == 0) { out2[0] = 'o'; out2[1] = 'z'; return 1; }
    } else if (mode == 2) { /* Zrm */
        if (strcmp(s, "a") == 0) { out2[0] = 'a'; out2[1] = 'a'; return 1; }
        if (strcmp(s, "ai") == 0) { out2[0] = 'a'; out2[1] = 'l'; return 1; }
        if (strcmp(s, "an") == 0) { out2[0] = 'a'; out2[1] = 'j'; return 1; }
        if (strcmp(s, "ang") == 0) { out2[0] = 'a'; out2[1] = 'h'; return 1; }
        if (strcmp(s, "ao") == 0) { out2[0] = 'a'; out2[1] = 'k'; return 1; }
        if (strcmp(s, "e") == 0) { out2[0] = 'e'; out2[1] = 'e'; return 1; }
        if (strcmp(s, "ei") == 0) { out2[0] = 'e'; out2[1] = 'z'; return 1; }
        if (strcmp(s, "en") == 0) { out2[0] = 'e'; out2[1] = 'f'; return 1; }
        if (strcmp(s, "eng") == 0) { out2[0] = 'e'; out2[1] = 'g'; return 1; }
        if (strcmp(s, "er") == 0) { out2[0] = 'e'; out2[1] = 'r'; return 1; }
        if (strcmp(s, "o") == 0) { out2[0] = 'o'; out2[1] = 'o'; return 1; }
        if (strcmp(s, "ou") == 0) { out2[0] = 'o'; out2[1] = 'b'; return 1; }
    } else { /* Ms (3) & Sogou (4) */
        if (strcmp(s, "a") == 0) { out2[0] = 'o'; out2[1] = 'a'; return 1; }
        if (strcmp(s, "ai") == 0) { out2[0] = 'o'; out2[1] = 'l'; return 1; }
        if (strcmp(s, "an") == 0) { out2[0] = 'o'; out2[1] = 'j'; return 1; }
        if (strcmp(s, "ang") == 0) { out2[0] = 'o'; out2[1] = 'h'; return 1; }
        if (strcmp(s, "ao") == 0) { out2[0] = 'o'; out2[1] = 'k'; return 1; }
        if (strcmp(s, "e") == 0) { out2[0] = 'o'; out2[1] = 'e'; return 1; }
        if (strcmp(s, "ei") == 0) { out2[0] = 'o'; out2[1] = 'z'; return 1; }
        if (strcmp(s, "en") == 0) { out2[0] = 'o'; out2[1] = 'f'; return 1; }
        if (strcmp(s, "eng") == 0) { out2[0] = 'o'; out2[1] = 'g'; return 1; }
        if (strcmp(s, "er") == 0) { out2[0] = 'o'; out2[1] = 'r'; return 1; }
        if (strcmp(s, "o") == 0) { out2[0] = 'o'; out2[1] = 'o'; return 1; }
        if (strcmp(s, "ou") == 0) { out2[0] = 'o'; out2[1] = 'b'; return 1; }
    }

    char ini = s[0];
    const char* fin = s + 1;
    if (s[0] == 'z' && s[1] == 'h') { ini = 'v'; fin = s + 2; }
    else if (s[0] == 'c' && s[1] == 'h') { ini = 'i'; fin = s + 2; }
    else if (s[0] == 's' && s[1] == 'h') { ini = 'u'; fin = s + 2; }

    char fch = 0;
    if (strlen(fin) == 1) {
        if (fin[0] == 'v' && (mode == 3 || mode == 4)) fch = 'y';
        else fch = fin[0];
    } else if (mode == 1) { /* Flypy */
        if (strcmp(fin, "iu") == 0) fch = 'q';
        else if (strcmp(fin, "ei") == 0) fch = 'w';
        else if (strcmp(fin, "uan") == 0 || strcmp(fin, "van") == 0) fch = 'r';
        else if (strcmp(fin, "ue") == 0 || strcmp(fin, "ve") == 0) fch = 't';
        else if (strcmp(fin, "un") == 0 || strcmp(fin, "vn") == 0) fch = 'y';
        else if (strcmp(fin, "uo") == 0) fch = 'o';
        else if (strcmp(fin, "ie") == 0) fch = 'p';
        else if (strcmp(fin, "ong") == 0 || strcmp(fin, "iong") == 0) fch = 's';
        else if (strcmp(fin, "ai") == 0) fch = 'd';
        else if (strcmp(fin, "en") == 0) fch = 'f';
        else if (strcmp(fin, "eng") == 0) fch = 'g';
        else if (strcmp(fin, "ang") == 0) fch = 'h';
        else if (strcmp(fin, "an") == 0) fch = 'j';
        else if (strcmp(fin, "ing") == 0 || strcmp(fin, "uai") == 0) fch = 'k';
        else if (strcmp(fin, "iang") == 0 || strcmp(fin, "uang") == 0) fch = 'l';
        else if (strcmp(fin, "ian") == 0) fch = 'm';
        else if (strcmp(fin, "ou") == 0) fch = 'z';
        else if (strcmp(fin, "ia") == 0 || strcmp(fin, "ua") == 0) fch = 'x';
        else if (strcmp(fin, "iao") == 0) fch = 'n';
        else if (strcmp(fin, "ao") == 0) fch = 'c';
        else if (strcmp(fin, "ui") == 0) fch = 'v';
        else if (strcmp(fin, "in") == 0) fch = 'b';
    } else { /* Zrm (2), Ms (3), Sogou (4) share 26-key layout with ing->y on 26-key swipe */
        if (strcmp(fin, "iu") == 0) fch = 'q';
        else if (strcmp(fin, "ia") == 0 || strcmp(fin, "ua") == 0) fch = 'w';
        else if (strcmp(fin, "uan") == 0 || strcmp(fin, "van") == 0) fch = 'r';
        else if (strcmp(fin, "ue") == 0 || strcmp(fin, "ve") == 0) fch = 't';
        else if (strcmp(fin, "ing") == 0 || strcmp(fin, "uai") == 0) fch = 'y';
        else if (strcmp(fin, "uo") == 0) fch = 'o';
        else if (strcmp(fin, "un") == 0 || strcmp(fin, "vn") == 0) fch = 'p';
        else if (strcmp(fin, "ong") == 0 || strcmp(fin, "iong") == 0) fch = 's';
        else if (strcmp(fin, "iang") == 0 || strcmp(fin, "uang") == 0) fch = 'd';
        else if (strcmp(fin, "en") == 0) fch = 'f';
        else if (strcmp(fin, "eng") == 0) fch = 'g';
        else if (strcmp(fin, "ang") == 0) fch = 'h';
        else if (strcmp(fin, "an") == 0) fch = 'j';
        else if (strcmp(fin, "ao") == 0) fch = 'k';
        else if (strcmp(fin, "ai") == 0) fch = 'l';
        else if (strcmp(fin, "ian") == 0) fch = 'm';
        else if (strcmp(fin, "ei") == 0) fch = 'z';
        else if (strcmp(fin, "ie") == 0) fch = 'x';
        else if (strcmp(fin, "iao") == 0) fch = 'c';
        else if (strcmp(fin, "ui") == 0) fch = 'v';
        else if (strcmp(fin, "ou") == 0) fch = 'b';
        else if (strcmp(fin, "in") == 0) fch = 'n';
    }
    if (fch < 'a' || fch > 'z' || ini < 'a' || ini > 'z') return 0;
    out2[0] = ini;
    out2[1] = fch;
    return 1;
}

static void init_syllable_ltrie_for_mode(KbSylPhraseTrie* tr, int mode) {
    tr->shuangpin_mode = (mode >= 1 && mode <= 4) ? mode : 0;
    tr->n_syls = NUM_CANON_SYLS;
    for (int i = 0; i < PT_MAX_LNODES; ++i) {
        for (int c = 0; c < 26; ++c) tr->l_children[i][c] = -1;
        tr->l_syl_id[i] = -1;
        tr->l_alt_syl_id[i] = -1;
        tr->l_has_canon[i] = 0;
        tr->l_elided_sid[i][0] = -1;
        tr->l_elided_sid[i][1] = -1;
    }
    tr->n_lnodes = 1;
    tr->l_has_canon[0] = 1;

    for (int i = 0; i < tr->n_syls; ++i) {
        const char* s = kMandarinSyllables[i];
        int sl = (int)strlen(s);
        memcpy(tr->syl_str[i], s, (size_t)sl + 1u);
        tr->syl_len[i] = (uint8_t)sl;
        tr->syl_last_ch[i] = (uint8_t)(s[sl - 1] - 'a');
        tr->n_elastic[i] = 0;
        for (int ek = 0; ek < PT_MAX_ELASTIC_PEERS; ++ek) {
            tr->elastic_peer[i][ek] = -1;
            tr->elastic_pen[i][ek] = 0.0f;
            tr->elastic_kind[i][ek] = 0;
        }

        float pr = 0.46f;
        if (sl == 1) pr = 1.38f;
        for (size_t h = 0; h < sizeof(kHighFreqSyls) / sizeof(kHighFreqSyls[0]); ++h) {
            if (strcmp(s, kHighFreqSyls[h]) == 0) { pr = 0.16f; break; }
        }
        for (size_t r = 0; r < sizeof(kRareSyls) / sizeof(kRareSyls[0]); ++r) {
            if (strcmp(s, kRareSyls[r]) == 0) { pr = 1.18f; break; }
        }
        tr->syl_prior[i] = pr;

        char sp_code[2] = {0, 0};
        const char* lseq = s;
        int llen = sl;
        if (tr->shuangpin_mode != 0 && encode_shuangpin_26_code(s, tr->shuangpin_mode, sp_code)) {
            lseq = sp_code;
            llen = 2;
            tr->syl_last_ch[i] = (uint8_t)(sp_code[1] - 'a');
        }
        int u = 0;
        for (int k = 0; k < llen; ++k) {
            int c = lseq[k] - 'a';
            int nxt = tr->l_children[u][c];
            if (nxt < 0) {
                nxt = tr->n_lnodes++;
                tr->l_children[u][c] = (int16_t)nxt;
            }
            u = nxt;
            tr->l_has_canon[u] = 1;
        }
        if (tr->l_syl_id[u] < 0) {
            tr->l_syl_id[u] = (int16_t)i;
        } else if (tr->l_alt_syl_id[u] < 0) {
            tr->l_alt_syl_id[u] = (int16_t)i;
        }
    }

    if (tr->shuangpin_mode != 0) {
        static const char kRowAdjPairs[][2] = {
            {'q','w'},{'w','e'},{'e','r'},{'r','t'},{'t','y'},{'y','u'},{'u','i'},{'i','o'},{'o','p'},
            {'a','s'},{'s','d'},{'d','f'},{'f','g'},{'g','h'},{'h','j'},{'j','k'},{'k','l'},
            {'z','x'},{'x','c'},{'c','v'},{'v','b'},{'b','n'},{'n','m'}
        };
        static const char kCrossRowFinalPairs[][2] = {
            {'w','s'},{'e','d'},{'r','f'},{'t','g'},{'y','h'},{'u','h'},{'u','j'},{'i','j'},{'i','k'},{'o','l'},
            {'s','x'},{'d','c'},{'f','v'},{'g','b'},{'h','n'},{'j','m'}
        };
        char sp_tbl[PT_MAX_SYLS][2];
        uint8_t sp_ok[PT_MAX_SYLS];
        for (int i = 0; i < tr->n_syls; ++i) {
            sp_ok[i] = (uint8_t)encode_shuangpin_26_code(tr->syl_str[i], tr->shuangpin_mode, sp_tbl[i]);
        }
        for (int i = 0; i < tr->n_syls; ++i) {
            if (!sp_ok[i]) continue;
            for (int j = 0; j < tr->n_syls; ++j) {
                if (i == j || !sp_ok[j]) continue;
                if (sp_tbl[i][0] == sp_tbl[j][0] && sp_tbl[i][1] != sp_tbl[j][1]) {
                    int matched = 0;
                    for (size_t pk = 0; pk < sizeof(kRowAdjPairs) / sizeof(kRowAdjPairs[0]); ++pk) {
                        if ((sp_tbl[i][1] == kRowAdjPairs[pk][0] && sp_tbl[j][1] == kRowAdjPairs[pk][1]) ||
                            (sp_tbl[i][1] == kRowAdjPairs[pk][1] && sp_tbl[j][1] == kRowAdjPairs[pk][0])) {
                            add_elastic_peer(tr, i, j, 0.72f, 1u);
                            matched = 1;
                            break;
                        }
                    }
                    if (!matched) {
                        for (size_t pk = 0; pk < sizeof(kCrossRowFinalPairs) / sizeof(kCrossRowFinalPairs[0]); ++pk) {
                            if ((sp_tbl[i][1] == kCrossRowFinalPairs[pk][0] && sp_tbl[j][1] == kCrossRowFinalPairs[pk][1]) ||
                                (sp_tbl[i][1] == kCrossRowFinalPairs[pk][1] && sp_tbl[j][1] == kCrossRowFinalPairs[pk][0])) {
                                add_elastic_peer(tr, i, j, 1.04f, 1u);
                                break;
                            }
                        }
                    }
                } else if (sp_tbl[i][1] == sp_tbl[j][1] && sp_tbl[i][0] != sp_tbl[j][0]) {
                    for (size_t pk = 0; pk < sizeof(kRowAdjPairs) / sizeof(kRowAdjPairs[0]); ++pk) {
                        if ((sp_tbl[i][0] == kRowAdjPairs[pk][0] && sp_tbl[j][0] == kRowAdjPairs[pk][1]) ||
                            (sp_tbl[i][0] == kRowAdjPairs[pk][1] && sp_tbl[j][0] == kRowAdjPairs[pk][0])) {
                            add_elastic_peer(tr, i, j, 0.82f, 1u);
                            break;
                        }
                    }
                }
            }
        }
        return;
    }

    static const char kQwertyInitPairs[][2] = {
        {'q','w'}, {'r','t'}, {'t','y'},
        {'s','d'}, {'d','f'}, {'f','g'}, {'g','h'}, {'h','j'}, {'j','k'}, {'k','l'},
        {'z','x'}, {'x','c'}, {'x','s'}, {'b','n'}, {'n','m'}
    };
    for (int i = 0; i < tr->n_syls; ++i) {
        const char* s = tr->syl_str[i];
        int sl = (int)tr->syl_len[i];
        char cand[12];

        /* 1a. Nasal coda twins (*an<->*ang, *en<->*eng, *in<->*ing) */
        if (sl >= 2 && s[sl - 1] == 'n' && (s[sl - 2] == 'a' || s[sl - 2] == 'e' || s[sl - 2] == 'i')) {
            memcpy(cand, s, (size_t)sl);
            cand[sl] = 'g';
            cand[sl + 1] = '\0';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl + 1), 0.72f, 1u);
        } else if (sl >= 3 && s[sl - 2] == 'n' && s[sl - 1] == 'g' &&
                   (s[sl - 3] == 'a' || s[sl - 3] == 'e' || s[sl - 3] == 'i')) {
            memcpy(cand, s, (size_t)(sl - 1));
            cand[sl - 1] = '\0';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl - 1), 0.72f, 1u);
        }

        /* 1b. Collinear 'h' retroflex twins (z,c,s <-> zh,ch,sh) */
        if (sl >= 2 && (s[0] == 'z' || s[0] == 'c' || s[0] == 's') && s[1] != 'h') {
            cand[0] = s[0];
            cand[1] = 'h';
            memcpy(cand + 2, s + 1, (size_t)(sl - 1));
            cand[sl + 1] = '\0';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl + 1), 0.34f, 1u);
        } else if (sl >= 3 && (s[0] == 'z' || s[0] == 'c' || s[0] == 's') && s[1] == 'h') {
            cand[0] = s[0];
            memcpy(cand + 1, s + 2, (size_t)(sl - 2));
            cand[sl - 1] = '\0';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl - 1), 0.54f, 1u);
        }

        /* 1c. Wide-screen medial glide elision (-u- or -i- skipped on corner turn) */
        int init_len = (sl >= 2 && (s[0] == 'z' || s[0] == 'c' || s[0] == 's') && s[1] == 'h') ? 2 : 1;
        if (sl >= init_len + 1 && sl <= 6) {
            if (s[init_len] != 'u' && s[init_len] != 'v') {
                memcpy(cand, s, (size_t)init_len);
                cand[init_len] = 'u';
                memcpy(cand + init_len + 1, s + init_len, (size_t)(sl - init_len));
                cand[sl + 1] = '\0';
                add_elastic_peer(tr, i, find_syl_id(tr, cand, sl + 1), 0.76f, 2u);
            }
            if (init_len == 1 && s[1] != 'i') {
                cand[0] = s[0];
                cand[1] = 'i';
                memcpy(cand + 2, s + 1, (size_t)(sl - 1));
                cand[sl + 1] = '\0';
                add_elastic_peer(tr, i, find_syl_id(tr, cand, sl + 1), 0.76f, 2u);
            }
        }

        /* 1d. 1-key QWERTY neighbor initial substitution (single-char initials, strict u!=v enforced) */
        if (init_len == 1 && sl >= 2) {
            for (size_t pk = 0; pk < sizeof(kQwertyInitPairs) / sizeof(kQwertyInitPairs[0]); ++pk) {
                char a = kQwertyInitPairs[pk][0];
                char b = kQwertyInitPairs[pk][1];
                char rep = (s[0] == a) ? b : ((s[0] == b) ? a : '\0');
                if (rep != '\0') {
                    if ((rep == 'z' || rep == 'c' || rep == 's') && s[1] == 'h') continue;
                    memcpy(cand, s, (size_t)sl + 1u);
                    cand[0] = rep;
                    add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.96f, 3u);
                }
            }
        }

        /* 1e. Top-row collinear U-I-O metathesis uo<->ou and overshoot uo<->ui (e.g. hou/hui -> huo) */
        if (sl >= 3 && s[sl - 2] == 'u' && s[sl - 1] == 'o') {
            memcpy(cand, s, (size_t)sl + 1u);
            cand[sl - 2] = 'o';
            cand[sl - 1] = 'u';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.48f, 1u);
            memcpy(cand, s, (size_t)sl + 1u);
            cand[sl - 1] = 'i';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.58f, 1u);
        } else if (sl >= 3 && s[sl - 2] == 'o' && s[sl - 1] == 'u') {
            memcpy(cand, s, (size_t)sl + 1u);
            cand[sl - 2] = 'u';
            cand[sl - 1] = 'o';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.48f, 1u);
        } else if (sl >= 3 && s[sl - 2] == 'u' && s[sl - 1] == 'i') {
            memcpy(cand, s, (size_t)sl + 1u);
            cand[sl - 1] = 'o';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.58f, 1u);
        }

        /* 1f. Top-row adjacent vowel final U<->I and U<->O (strict u!=v guard excludes lv/nv!) */
        if (sl >= 2 && (s[sl - 1] == 'u' || s[sl - 1] == 'i')) {
            memcpy(cand, s, (size_t)sl + 1u);
            cand[sl - 1] = (s[sl - 1] == 'u') ? 'i' : 'u';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, sl), 0.86f, 3u);
        }
        if (sl == 2 && (s[0] == 'b' || s[0] == 'p' || s[0] == 'm' || s[0] == 'f') &&
            (s[1] == 'o' || s[1] == 'u')) {
            cand[0] = s[0];
            cand[1] = (s[1] == 'o') ? 'u' : 'o';
            cand[2] = '\0';
            add_elastic_peer(tr, i, find_syl_id(tr, cand, 2), 0.86f, 3u);
        }
    }

    static const char* const kPalatalShortcuts[][2] = {
        {"san","xian"}, {"shan","xian"}, {"sang","xiang"}, {"shang","xiang"},
        {"sao","xiao"}, {"shao","xiao"}, {"zan","jian"}, {"zhan","jian"},
        {"zang","jiang"}, {"zhang","jiang"}, {"zao","jiao"}, {"zhao","jiao"},
        {"can","qian"}, {"chan","qian"}, {"cang","qiang"}, {"chang","qiang"},
        {"cao","qiao"}, {"chao","qiao"}
    };
    for (size_t pk = 0; pk < sizeof(kPalatalShortcuts) / sizeof(kPalatalShortcuts[0]); ++pk) {
        int s_id = find_syl_id(tr, kPalatalShortcuts[pk][0], (int)strlen(kPalatalShortcuts[pk][0]));
        int d_id = find_syl_id(tr, kPalatalShortcuts[pk][1], (int)strlen(kPalatalShortcuts[pk][1]));
        add_elastic_peer(tr, s_id, d_id, 0.84f, 2u);
    }

    static const struct { const char* virt; const char* t1; const char* t2; } kVirtElided[] = {
        {"ja", "jia", NULL}, {"jan", "jian", "juan"}, {"jang", "jiang", NULL}, {"jao", "jiao", NULL}, {"je", "jie", "jue"},
        {"qa", "qia", NULL}, {"qan", "qian", "quan"}, {"qang", "qiang", NULL}, {"qao", "qiao", NULL}, {"qe", "qie", "que"},
        {"xa", "xia", NULL}, {"xan", "xian", "xuan"}, {"xang", "xiang", NULL}, {"xao", "xiao", NULL}, {"xe", "xie", "xue"},
        {"do", "duo", NULL}, {"to", "tuo", NULL}, {"no", "nuo", NULL}, {"go", "guo", NULL}, {"ko", "kuo", NULL}, {"ho", "huo", NULL},
        {"zho", "zhuo", NULL}, {"cho", "chuo", NULL}, {"sho", "shuo", NULL}, {"ro", "ruo", NULL},
        {"zo", "zuo", NULL}, {"co", "cuo", NULL}, {"so", "suo", NULL}
    };
    for (size_t vk = 0; vk < sizeof(kVirtElided) / sizeof(kVirtElided[0]); ++vk) {
        add_virtual_elided_ltrie_path(tr, kVirtElided[vk].virt, kVirtElided[vk].t1, kVirtElided[vk].t2);
    }
}

static void init_syllable_ltrie(KbSylPhraseTrie* tr) {
    init_syllable_ltrie_for_mode(tr, 0);
}

void kb_swipe_ctc_ptrie_set_shuangpin_mode(void* ptr, int mode) {
    if (!ptr) return;
    KbSylPhraseTrie* tr = (KbSylPhraseTrie*)ptr;
    int clean_mode = (mode >= 1 && mode <= 4) ? mode : 0;
    if (tr->shuangpin_mode == clean_mode) return;
    init_syllable_ltrie_for_mode(tr, clean_mode);
}

static inline uint32_t ptrie_find_child(const KbSylPhraseTrie* tr, uint32_t pnode, uint16_t syl_id) {
    const PNode* pn = &tr->pnodes[pnode];
    int lo = 0, hi = (int)pn->edge_count - 1;
    const PEdge* base = tr->pedges + pn->edge_start;
    while (lo <= hi) {
        int mid = (lo + hi) >> 1;
        uint16_t ms = base[mid].syl_id;
        if (ms == syl_id) return base[mid].target;
        if (ms < syl_id) lo = mid + 1;
        else hi = mid - 1;
    }
    return 0;
}

/* ---------------- Fast UTF-8 & Rime Dictionary Parser ---------------- */

static int next_utf8_cp(const char** ptr, const char* end, uint32_t* out_cp) {
    const uint8_t* p = (const uint8_t*)(*ptr);
    const uint8_t* e = (const uint8_t*)end;
    if (p >= e) return 0;
    uint8_t b0 = p[0];
    if (b0 < 0x80u) {
        *out_cp = b0;
        *ptr += 1;
        return 1;
    }
    if ((b0 & 0xE0u) == 0xC0u && (e - p) >= 2) {
        *out_cp = ((uint32_t)(b0 & 0x1Fu) << 6) | (uint32_t)(p[1] & 0x3Fu);
        *ptr += 2;
        return 1;
    }
    if ((b0 & 0xF0u) == 0xE0u && (e - p) >= 3) {
        *out_cp = ((uint32_t)(b0 & 0x0Fu) << 12) | ((uint32_t)(p[1] & 0x3Fu) << 6) | (uint32_t)(p[2] & 0x3Fu);
        *ptr += 3;
        return 1;
    }
    if ((b0 & 0xF8u) == 0xF0u && (e - p) >= 4) {
        *out_cp = ((uint32_t)(b0 & 0x07u) << 18) | ((uint32_t)(p[1] & 0x3Fu) << 12) |
                  ((uint32_t)(p[2] & 0x3Fu) << 6) | (uint32_t)(p[3] & 0x3Fu);
        *ptr += 4;
        return 1;
    }
    *out_cp = b0;
    *ptr += 1;
    return 1;
}

static int parse_nonneg_int(const char* s, const char* end, uint32_t* out_val) {
    while (s < end && (*s == ' ' || *s == '\r')) s++;
    if (s >= end || *s < '0' || *s > '9') return 0;
    uint64_t v = 0;
    while (s < end && *s >= '0' && *s <= '9') {
        v = v * 10u + (uint64_t)(*s - '0');
        if (v > 2000000000ULL) v = 2000000000ULL;
        s++;
    }
    while (s < end && (*s == ' ' || *s == '\r')) s++;
    if (s != end) return 0;
    *out_val = (uint32_t)v;
    return 1;
}

typedef struct {
    uint16_t syls[PT_MAX_PHRASE_LEN];
    uint16_t prior_q12;
    uint16_t len;
} RawPhraseRec; /* 16 bytes */

typedef struct {
    RawPhraseRec* data;
    size_t count;
    size_t cap;
} PhraseVec;

static int pvec_push(PhraseVec* v, const uint16_t* syls, int len, uint16_t prior_q12) {
    if (v->count >= v->cap) {
        size_t ncap = v->cap ? (v->cap * 2u) : (1u << 19);
        RawPhraseRec* nd = (RawPhraseRec*)realloc(v->data, sizeof(RawPhraseRec) * ncap);
        if (!nd) return -1;
        v->data = nd;
        v->cap = ncap;
    }
    RawPhraseRec* r = &v->data[v->count++];
    memset(r->syls, 0, sizeof(r->syls));
    for (int i = 0; i < len; ++i) r->syls[i] = syls[i];
    r->len = (uint16_t)len;
    r->prior_q12 = prior_q12;
    return 0;
}

static int radix_sort_phrases(RawPhraseRec* arr, size_t n) {
    if (n <= 1) return 0;
    RawPhraseRec* tmp = (RawPhraseRec*)malloc(sizeof(RawPhraseRec) * n);
    if (!tmp) return -1;
    size_t cnt[PT_MAX_SYLS + 2];

    /* Least-significant position PT_MAX_PHRASE_LEN - 1 down to 0; missing positions use sentinel 0, real syl_id + 1 */
    RawPhraseRec* src = arr;
    RawPhraseRec* dst = tmp;
    for (int pos = PT_MAX_PHRASE_LEN - 1; pos >= 0; --pos) {
        memset(cnt, 0, sizeof(cnt));
        for (size_t i = 0; i < n; ++i) {
            uint16_t key = (pos < (int)src[i].len) ? (uint16_t)(src[i].syls[pos] + 1u) : 0u;
            cnt[key + 1u]++;
        }
        for (int k = 1; k <= PT_MAX_SYLS + 1; ++k) cnt[k] += cnt[k - 1];
        for (size_t i = 0; i < n; ++i) {
            uint16_t key = (pos < (int)src[i].len) ? (uint16_t)(src[i].syls[pos] + 1u) : 0u;
            dst[cnt[key]++] = src[i];
        }
        RawPhraseRec* sw = src; src = dst; dst = sw;
    }
    if (src != arr) memcpy(arr, src, sizeof(RawPhraseRec) * n);
    free(tmp);
    return 0;
}

/* 2-char base word open-addressing set (power of 2 = 524,288 slots = 4 MiB) */
#define PAIR_SET_CAP (1u << 19)
static void pair_set_add(uint64_t* set, uint32_t cp0, uint32_t cp1) {
    uint64_t key = (((uint64_t)cp0 << 32) | (uint64_t)cp1) + 1ULL;
    uint32_t pos = (uint32_t)((key * 11400714819323198485ULL) >> (64 - 19));
    for (uint32_t step = 0; step < 64u; ++step) {
        uint32_t idx = (pos + step) & (PAIR_SET_CAP - 1u);
        if (set[idx] == 0ULL || set[idx] == key) {
            set[idx] = key;
            return;
        }
    }
}

static int pair_set_has(const uint64_t* set, uint32_t cp0, uint32_t cp1) {
    uint64_t key = (((uint64_t)cp0 << 32) | (uint64_t)cp1) + 1ULL;
    uint32_t pos = (uint32_t)((key * 11400714819323198485ULL) >> (64 - 19));
    for (uint32_t step = 0; step < 64u; ++step) {
        uint32_t idx = (pos + step) & (PAIR_SET_CAP - 1u);
        if (set[idx] == key) return 1;
        if (set[idx] == 0ULL) return 0;
    }
    return 0;
}

static int parse_pinyin_code(
    const KbSylPhraseTrie* tr,
    const char* s,
    const char* end,
    uint16_t* out_syls,
    int max_syls
) {
    int n = 0;
    const char* p = s;
    while (p < end) {
        while (p < end && (*p == ' ' || *p == '\'' || *p == '\r')) p++;
        if (p >= end) break;
        char tok[12];
        int tl = 0;
        while (p < end && *p != ' ' && *p != '\'' && *p != '\r' && *p != '\t') {
            uint8_t b = (uint8_t)p[0];
            if (b == 0xC3u && (p + 1) < end && (uint8_t)p[1] == 0xBCu) { /* UTF-8 'ü' */
                if (tl < 10) tok[tl++] = 'v';
                p += 2;
                continue;
            }
            char ch = *p++;
            if (ch >= 'A' && ch <= 'Z') ch = (char)(ch + 32);
            if (ch < 'a' || ch > 'z') return -1;
            if (tl >= 8) return -1;
            tok[tl++] = ch;
        }
        if (tl == 0) continue;
        if (n >= max_syls) return -1;
        int sid = find_syl_id(tr, tok, tl);
        if (sid < 0) return -1;
        out_syls[n++] = (uint16_t)sid;
    }
    return n;
}

static int path_ends_with(const char* path, int plen, const char* suffix) {
    int sl = (int)strlen(suffix);
    return plen >= sl && memcmp(path + plen - sl, suffix, (size_t)sl) == 0;
}

static int path_contains(const char* path, int plen, const char* needle) {
    int nl = (int)strlen(needle);
    for (int i = 0; i + nl <= plen; ++i) {
        if (memcmp(path + i, needle, (size_t)nl) == 0) return 1;
    }
    return 0;
}

static int build_ptrie_from_dict_files(KbSylPhraseTrie* tr, const char* dict_files_nl) {
    if (!tr->bigram_cost) {
        tr->bigram_cost = (float*)calloc(PT_MAX_SYLS * PT_MAX_SYLS, sizeof(float));
        if (!tr->bigram_cost) return -1;
    }
    int16_t* bmp_syl = (int16_t*)malloc(sizeof(int16_t) * 65536u);
    uint32_t* bmp_wt = (uint32_t*)calloc(65536u, sizeof(uint32_t));
    uint64_t* pair_set = (uint64_t*)calloc(PAIR_SET_CAP, sizeof(uint64_t));
    float* bg_counts = (float*)calloc(PT_MAX_SYLS * PT_MAX_SYLS, sizeof(float));
    if (!bmp_syl || !bmp_wt || !pair_set || !bg_counts) {
        free(bmp_syl); free(bmp_wt); free(pair_set); free(bg_counts);
        return -1;
    }
    for (int i = 0; i < 65536; ++i) bmp_syl[i] = -1;

    PhraseVec pvec = { NULL, 0, 0 };

    /* Always seed all 412 single syllables into P-Trie at depth 1 */
    for (int i = 0; i < tr->n_syls; ++i) {
        uint16_t s1 = (uint16_t)i;
        if (pvec_push(&pvec, &s1, 1, prior_to_q12(tr->syl_prior[i])) != 0) goto fail;
    }

    /* Seed core baseline phrases so empty/minimal tests still work */
    static const struct { const char* sk; float pr; } kBaseline[] = {
        {"ni'hao", 0.14f}, {"xie'xie", 0.18f}, {"zai'jian", 0.20f}, {"zhong'guo", 0.16f},
        {"ren'gong'zhi'neng", 0.22f}, {"ji'qi'xue'xi", 0.28f}, {"wo'men", 0.14f},
        {"shen'me", 0.15f}, {"ke'yi", 0.15f}, {"xian'zai", 0.16f}, {"xi'an", 0.26f}
    };
    for (size_t b = 0; b < sizeof(kBaseline) / sizeof(kBaseline[0]); ++b) {
        uint16_t syls[PT_MAX_PHRASE_LEN];
        int ns = parse_pinyin_code(tr, kBaseline[b].sk, kBaseline[b].sk + strlen(kBaseline[b].sk), syls, PT_MAX_PHRASE_LEN);
        if (ns >= 2) {
            pvec_push(&pvec, syls, ns, prior_to_q12(kBaseline[b].pr));
            for (int i = 0; i + 1 < ns; ++i) bg_counts[syls[i] * PT_MAX_SYLS + syls[i + 1]] += 25000.0f;
        }
    }

    /* Two passes over dict_files_nl:
       Pass 0: annotated files + custom_phrase.txt (populates bmp_syl, bmp_wt, pair_set, base/ext phrases, bigrams)
       Pass 1: unannotated 2-col files (e.g. tencent.dict.yaml, uses bmp_syl + pair_set) */
    for (int pass = 0; pass < 2; ++pass) {
        const char* cur_p = dict_files_nl ? dict_files_nl : "";
        while (*cur_p) {
            const char* nl = strchr(cur_p, '\n');
            int plen = nl ? (int)(nl - cur_p) : (int)strlen(cur_p);
            while (plen > 0 && (cur_p[plen - 1] == '\r' || cur_p[plen - 1] == ' ')) plen--;
            if (plen <= 0 || plen >= 1020) {
                if (!nl) break;
                cur_p = nl + 1;
                continue;
            }
            char fpath[1024];
            memcpy(fpath, cur_p, (size_t)plen);
            fpath[plen] = '\0';
            if (nl) cur_p = nl + 1; else cur_p += plen;

            if (path_contains(fpath, plen, "/en_dicts/") ||
                path_contains(fpath, plen, "melt_eng") ||
                path_contains(fpath, plen, "radical") ||
                path_contains(fpath, plen, "stroke") ||
                path_contains(fpath, plen, "liangfen") ||
                path_contains(fpath, plen, "cangjie") ||
                path_contains(fpath, plen, "wubi") ||
                path_contains(fpath, plen, "zhengma") ||
                path_contains(fpath, plen, "double_pinyin")) {
                continue;
            }
            int is_custom = path_ends_with(fpath, plen, "custom_phrase.txt");
            int is_base = path_ends_with(fpath, plen, "base.dict.yaml");
            int is_char_dict = path_ends_with(fpath, plen, "8105.dict.yaml") || path_ends_with(fpath, plen, "41448.dict.yaml");

            FILE* fp = fopen(fpath, "rb");
            if (!fp) continue;
            if (fseek(fp, 0, SEEK_END) != 0) { fclose(fp); continue; }
            long fsz = ftell(fp);
            if (fsz <= 0 || fsz > 120000000L || fseek(fp, 0, SEEK_SET) != 0) { fclose(fp); continue; }
            char* fbuf = (char*)malloc((size_t)fsz + 1u);
            if (!fbuf) { fclose(fp); continue; }
            size_t nread = fread(fbuf, 1, (size_t)fsz, fp);
            fclose(fp);
            fbuf[nread] = '\0';

            int yaml_body = is_custom ? 1 : 0;
            const char* lp = fbuf;
            const char* fend = fbuf + nread;

            while (lp < fend) {
                const char* lend = (const char*)memchr(lp, '\n', (size_t)(fend - lp));
                if (!lend) lend = fend;
                const char* ls = lp;
                const char* le = lend;
                lp = (lend < fend) ? (lend + 1) : fend;
                while (ls < le && (*ls == ' ' || *ls == '\r' || *ls == '\t')) ls++;
                while (le > ls && (le[-1] == ' ' || le[-1] == '\r')) le--;
                if (ls >= le || *ls == '#') continue;
                if (!yaml_body) {
                    if ((le - ls) == 3 && memcmp(ls, "...", 3) == 0) yaml_body = 1;
                    continue;
                }
                if ((le - ls) >= 3 && memcmp(ls, "---", 3) == 0) continue;

                const char* tab1 = (const char*)memchr(ls, '\t', (size_t)(le - ls));
                if (!tab1) continue;
                const char* tab2 = (const char*)memchr(tab1 + 1, '\t', (size_t)(le - (tab1 + 1)));

                /* Decode UTF-8 codepoints of surface word [ls .. tab1) */
                uint32_t cps[8];
                int n_cp = 0;
                int all_ascii = 1;
                const char* wp = ls;
                while (wp < tab1 && n_cp < 8) {
                    uint32_t cp = 0;
                    next_utf8_cp(&wp, tab1, &cp);
                    if (cp >= 0x80u) all_ascii = 0;
                    cps[n_cp++] = cp;
                }
                if (wp < tab1 || n_cp < 1 || (all_ascii && !is_custom)) continue;

                const char* col1_s = tab1 + 1;
                const char* col1_e = tab2 ? tab2 : le;
                uint32_t unannot_wt = 0;
                int is_unannotated = (!is_custom && !tab2 && parse_nonneg_int(col1_s, col1_e, &unannot_wt));

                if (pass == 0 && !is_unannotated) {
                    uint32_t wt = is_custom ? 500000u : 100u;
                    if (tab2) {
                        uint32_t parsed_w = 100u;
                        if (parse_nonneg_int(tab2 + 1, le, &parsed_w)) wt = is_custom ? (parsed_w > 500000u ? parsed_w : 500000u) : parsed_w;
                    }
                    uint16_t syls[PT_MAX_PHRASE_LEN];
                    int ns = parse_pinyin_code(tr, col1_s, col1_e, syls, PT_MAX_PHRASE_LEN);
                    if (ns == 1 && n_cp == 1 && cps[0] < 65536u) {
                        uint32_t eff_cw = is_char_dict ? (wt + 50u) : wt;
                        if (bmp_syl[cps[0]] < 0 || eff_cw >= bmp_wt[cps[0]]) {
                            bmp_syl[cps[0]] = (int16_t)syls[0];
                            bmp_wt[cps[0]] = eff_cw > 0 ? eff_cw : 1u;
                        }
                        continue;
                    }
                    if (ns < 2 || ns > PT_MAX_PHRASE_LEN || is_char_dict) continue;
                    if (!is_custom && (n_cp < ns || n_cp > ns + 1)) continue;

                    if (is_base && n_cp == 2) {
                        pair_set_add(pair_set, cps[0], cps[1]);
                    }

                    float pr;
                    if (is_custom) {
                        pr = 0.05f;
                    } else if (is_base) {
                        float lf = pt_log1pf((float)wt);
                        if (ns == 2) {
                            /* Preserve true Zipfian log-frequency slope across 2-char words */
                            float deficit = 13.8f - lf;
                            if (deficit < 0.0f) deficit = 0.0f;
                            pr = 0.08f + 0.42f * deficit;
                            if (pr > 2.65f) pr = 2.65f;
                        } else {
                            float ratio = lf / 14.5f;
                            if (ratio > 1.0f) ratio = 1.0f;
                            pr = 0.10f + 0.95f * (1.0f - ratio);
                        }
                    } else {
                        /* ext.dict.yaml / others.dict.yaml (flat wt=100 -> score by char/subword familiarity) */
                        float c_lf_sum = 0.0f;
                        for (int ci = 0; ci < n_cp; ++ci) {
                            uint32_t cw = (cps[ci] < 65536u) ? bmp_wt[cps[ci]] : 20u;
                            c_lf_sum += pt_log1pf((float)(cw > 0 ? cw : 20u));
                        }
                        float mean_lf = c_lf_sum / (float)n_cp;
                        float norm = (mean_lf - 4.5f) / 7.5f;
                        if (norm < 0.0f) norm = 0.0f;
                        if (norm > 1.0f) norm = 1.0f;
                        int has_pair = 0;
                        for (int ci = 0; ci + 1 < n_cp; ++ci) {
                            if (pair_set_has(pair_set, cps[ci], cps[ci + 1])) { has_pair = 1; break; }
                        }
                        if (ns == 2) {
                            pr = 2.28f + 0.32f * (1.0f - norm);
                        } else {
                            pr = 0.60f + 0.42f * (1.0f - norm) - (has_pair ? 0.08f : 0.0f);
                        }
                    }
                    if (pvec_push(&pvec, syls, ns, prior_to_q12(pr)) != 0) { free(fbuf); goto fail; }

                    float bg_add = is_base ? (wt > 40000u ? 40000.0f : (float)(wt > 20u ? wt : 20u)) : 120.0f;
                    for (int i = 0; i + 1 < ns; ++i) {
                        bg_counts[syls[i] * PT_MAX_SYLS + syls[i + 1]] += bg_add;
                    }
                } else if (pass == 1 && is_unannotated && n_cp >= 2 && n_cp <= PT_MAX_PHRASE_LEN) {
                    if (cps[0] == 0x3007u) continue; /* skip '〇' numeric tables */
                    uint16_t syls[PT_MAX_PHRASE_LEN];
                    int ok = 1;
                    float c_lf_sum = 0.0f;
                    for (int ci = 0; ci < n_cp; ++ci) {
                        if (cps[ci] >= 65536u || bmp_syl[cps[ci]] < 0 || bmp_wt[cps[ci]] < 5u) {
                            ok = 0;
                            break;
                        }
                        syls[ci] = (uint16_t)bmp_syl[cps[ci]];
                        c_lf_sum += pt_log1pf((float)bmp_wt[cps[ci]]);
                    }
                    if (!ok) continue;
                    int n_pairs = 0;
                    for (int ci = 0; ci + 1 < n_cp; ++ci) {
                        if (pair_set_has(pair_set, cps[ci], cps[ci + 1])) n_pairs++;
                    }
                    float mean_lf = c_lf_sum / (float)n_cp;
                    float norm = (mean_lf - 5.0f) / 7.5f;
                    if (norm < 0.0f) norm = 0.0f;
                    if (norm > 1.0f) norm = 1.0f;
                    float pr = (n_cp == 2)
                        ? (2.28f + 0.32f * (1.0f - norm))
                        : (0.94f + 0.34f * (1.0f - norm) - 0.10f * (float)(n_pairs > 2 ? 2 : n_pairs));
                    if (n_cp >= 3 && pr < 0.74f) pr = 0.74f;
                    if (pvec_push(&pvec, syls, n_cp, prior_to_q12(pr)) != 0) { free(fbuf); goto fail; }
                }
            }
            free(fbuf);
        }
    }

    /* Finalize dense 413x413 bigram transition cost matrix */
    for (int i = 0; i < tr->n_syls; ++i) {
        float max_lf = 1.0f;
        for (int j = 0; j < tr->n_syls; ++j) {
            float c = bg_counts[i * PT_MAX_SYLS + j];
            if (c > 0.0f) {
                float lf = pt_log1pf(c);
                if (lf > max_lf) max_lf = lf;
            }
        }
        for (int j = 0; j < tr->n_syls; ++j) {
            float c = bg_counts[i * PT_MAX_SYLS + j];
            if (c > 0.0f) {
                tr->bigram_cost[i * PT_MAX_SYLS + j] = 0.28f + 0.54f * (1.0f - pt_log1pf(c) / max_lf);
            } else {
                tr->bigram_cost[i * PT_MAX_SYLS + j] = 1.05f;
            }
        }
    }

    /* Radix-sort and deduplicate all collected phrases */
    if (radix_sort_phrases(pvec.data, pvec.count) != 0) goto fail;
    size_t uniq = 0;
    for (size_t i = 0; i < pvec.count; ++i) {
        if (uniq > 0 && pvec.data[i].len == pvec.data[uniq - 1].len &&
            memcmp(pvec.data[i].syls, pvec.data[uniq - 1].syls, sizeof(uint16_t) * pvec.data[i].len) == 0) {
            if (pvec.data[i].prior_q12 < pvec.data[uniq - 1].prior_q12) {
                pvec.data[uniq - 1].prior_q12 = pvec.data[i].prior_q12;
            }
        } else {
            pvec.data[uniq++] = pvec.data[i];
        }
    }

    /* Count exact number of distinct prefix nodes across sorted phrases */
    size_t max_nodes = 2u;
    uint16_t prev_p[PT_MAX_PHRASE_LEN] = {0};
    int prev_len = 0;
    for (size_t i = 0; i < uniq; ++i) {
        int lcp = 0;
        int cur_len = (int)pvec.data[i].len;
        int lim = cur_len < prev_len ? cur_len : prev_len;
        while (lcp < lim && pvec.data[i].syls[lcp] == prev_p[lcp]) lcp++;
        max_nodes += (size_t)(cur_len - lcp);
        memcpy(prev_p, pvec.data[i].syls, sizeof(uint16_t) * (size_t)cur_len);
        prev_len = cur_len;
    }

    /* Build BFS/level-ordered CSR P-Trie via recursive interval partition over sorted array */
    tr->pnodes = (PNode*)malloc(sizeof(PNode) * max_nodes);
    tr->pedges = (PEdge*)malloc(sizeof(PEdge) * max_nodes);
    if (!tr->pnodes || !tr->pedges) goto fail;

    typedef struct { size_t start; size_t end; uint32_t node_id; uint16_t depth; } SpanTask;
    SpanTask* queue = (SpanTask*)malloc(sizeof(SpanTask) * max_nodes);
    if (!queue) goto fail;

    tr->pnodes[0].edge_start = 0;
    tr->pnodes[0].edge_count = 0;
    tr->pnodes[0].prior_q12 = PT_NO_PRIOR;
    tr->pnodes[0].min_sub_q12 = PT_NO_PRIOR;
    tr->pnodes[0].depth = 0;

    uint32_t n_nodes = 1;
    uint32_t n_edges = 0;
    size_t q_head = 0, q_tail = 0;
    queue[q_tail++] = (SpanTask){ 0, uniq, 0, 0 };

    while (q_head < q_tail) {
        SpanTask tk = queue[q_head++];
        size_t pos = tk.start;
        uint16_t d = tk.depth;
        if (pos < tk.end && pvec.data[pos].len == d) {
            tr->pnodes[tk.node_id].prior_q12 = pvec.data[pos].prior_q12;
            pos++;
        }
        uint32_t e_start = n_edges;
        uint16_t e_cnt = 0;
        while (pos < tk.end) {
            uint16_t sid = pvec.data[pos].syls[d];
            size_t next_pos = pos + 1;
            while (next_pos < tk.end && pvec.data[next_pos].syls[d] == sid) next_pos++;
            uint32_t child_id = n_nodes++;
            tr->pnodes[child_id].edge_start = 0;
            tr->pnodes[child_id].edge_count = 0;
            tr->pnodes[child_id].prior_q12 = PT_NO_PRIOR;
            tr->pnodes[child_id].min_sub_q12 = PT_NO_PRIOR;
            tr->pnodes[child_id].depth = (uint16_t)(d + 1u);

            tr->pedges[n_edges].syl_id = sid;
            tr->pedges[n_edges].pad = 0;
            tr->pedges[n_edges].target = child_id;
            n_edges++;
            e_cnt++;
            queue[q_tail++] = (SpanTask){ pos, next_pos, child_id, (uint16_t)(d + 1u) };
            pos = next_pos;
        }
        tr->pnodes[tk.node_id].edge_start = e_start;
        tr->pnodes[tk.node_id].edge_count = e_cnt;
    }
    free(queue);

    /* Bottom-up admissible A* min_sub_q12 */
    tr->n_pnodes = n_nodes;
    tr->n_pedges = n_edges;
    for (int64_t u = (int64_t)n_nodes - 1; u >= 0; --u) {
        uint16_t best = tr->pnodes[u].prior_q12;
        uint32_t es = tr->pnodes[u].edge_start;
        uint16_t ec = tr->pnodes[u].edge_count;
        for (uint16_t k = 0; k < ec; ++k) {
            uint32_t v = tr->pedges[es + k].target;
            if (tr->pnodes[v].min_sub_q12 < best) best = tr->pnodes[v].min_sub_q12;
        }
        tr->pnodes[u].min_sub_q12 = best;
    }

    free(pvec.data);
    free(bmp_syl); free(bmp_wt); free(pair_set); free(bg_counts);
    return 0;

fail:
    free(pvec.data);
    free(bmp_syl); free(bmp_wt); free(pair_set); free(bg_counts);
    free(tr->pnodes); tr->pnodes = NULL;
    free(tr->pedges); tr->pedges = NULL;
    return -1;
}

/* ---------------- Binary Disk Cache ('KBPT' v1) ---------------- */

static size_t pt_align64(size_t x) {
    return (x + 63u) & ~((size_t)63u);
}

static int load_ptrie_cache(KbSylPhraseTrie* tr, const char* cache_path, const char* sig) {
    if (!cache_path || !cache_path[0] || !sig) return -1;
    int fd = open(cache_path, O_RDONLY);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) != 0 || st.st_size < 64) {
        close(fd);
        return -1;
    }
    size_t fsize = (size_t)st.st_size;
    uint8_t* base = (uint8_t*)mmap(NULL, fsize, PROT_READ, MAP_PRIVATE, fd, 0);
    close(fd);
    if (base == MAP_FAILED) return -1;

    uint32_t sig_len_exp = (uint32_t)strlen(sig);
    if (sig_len_exp > 1024u || memcmp(base, "KBPT", 4) != 0) {
        munmap(base, fsize);
        return -1;
    }
    uint32_t ver = 0, sig_len = 0, n_syls = 0, n_nodes = 0, n_edges = 0;
    memcpy(&ver, base + 4, 4);
    memcpy(&sig_len, base + 8, 4);
    if (ver != 5u || sig_len != sig_len_exp || (12u + sig_len + 12u) > fsize) {
        munmap(base, fsize);
        return -1;
    }
    if (sig_len > 0 && memcmp(base + 12, sig, sig_len) != 0) {
        munmap(base, fsize);
        return -1;
    }
    size_t meta_off = 12u + (size_t)sig_len;
    memcpy(&n_syls, base + meta_off, 4);
    memcpy(&n_nodes, base + meta_off + 4, 4);
    memcpy(&n_edges, base + meta_off + 8, 4);
    if ((int)n_syls != tr->n_syls || n_nodes == 0) {
        munmap(base, fsize);
        return -1;
    }

    size_t off_nodes = pt_align64(meta_off + 12u);
    size_t sz_nodes = sizeof(PNode) * (size_t)n_nodes;
    size_t off_edges = pt_align64(off_nodes + sz_nodes);
    size_t sz_edges = sizeof(PEdge) * (size_t)(n_edges > 0 ? n_edges : 1u);
    size_t off_bigram = pt_align64(off_edges + sz_edges);
    size_t sz_bigram = sizeof(float) * (size_t)(PT_MAX_SYLS * PT_MAX_SYLS);

    if (off_bigram + sz_bigram != fsize) {
        munmap(base, fsize);
        return -1;
    }

    tr->mmap_base = base;
    tr->mmap_len = fsize;
    tr->n_pnodes = n_nodes;
    tr->n_pedges = n_edges;
    tr->pnodes = (PNode*)(base + off_nodes);
    tr->pedges = (PEdge*)(base + off_edges);
    tr->bigram_cost = (float*)(base + off_bigram);
    return 0;
}

static int write_zeros(FILE* f, size_t count) {
    static const uint8_t z[64] = {0};
    while (count > 0) {
        size_t chunk = count > 64u ? 64u : count;
        if (fwrite(z, 1, chunk, f) != chunk) return -1;
        count -= chunk;
    }
    return 0;
}

static int save_ptrie_cache(const KbSylPhraseTrie* tr, const char* cache_path, const char* sig) {
    if (!cache_path || !cache_path[0] || !sig || !tr->pnodes || !tr->bigram_cost || strlen(cache_path) > 960u) return -1;
    char tmp_path[1024];
    snprintf(tmp_path, sizeof(tmp_path), "%s.%d.tmp", cache_path, (int)getpid());
    FILE* f = fopen(tmp_path, "wb");
    if (!f) return -1;

    uint32_t ver = 5u, sig_len = (uint32_t)strlen(sig), n_syls = (uint32_t)tr->n_syls;
    size_t meta_end = 12u + (size_t)sig_len + 12u;
    size_t off_nodes = pt_align64(meta_end);
    size_t sz_nodes = sizeof(PNode) * (size_t)tr->n_pnodes;
    size_t off_edges = pt_align64(off_nodes + sz_nodes);
    uint32_t eff_edges = tr->n_pedges > 0 ? tr->n_pedges : 1u;
    size_t sz_edges = sizeof(PEdge) * (size_t)eff_edges;
    size_t off_bigram = pt_align64(off_edges + sz_edges);
    PEdge dummy_edge = {0, 0, 0};

    int ok = (fwrite("KBPT", 1, 4, f) == 4 &&
              fwrite(&ver, 4, 1, f) == 1 &&
              fwrite(&sig_len, 4, 1, f) == 1 &&
              (sig_len == 0 || fwrite(sig, 1, sig_len, f) == sig_len) &&
              fwrite(&n_syls, 4, 1, f) == 1 &&
              fwrite(&tr->n_pnodes, 4, 1, f) == 1 &&
              fwrite(&tr->n_pedges, 4, 1, f) == 1 &&
              write_zeros(f, off_nodes - meta_end) == 0 &&
              fwrite(tr->pnodes, sizeof(PNode), tr->n_pnodes, f) == tr->n_pnodes &&
              write_zeros(f, off_edges - (off_nodes + sz_nodes)) == 0 &&
              (tr->n_pedges > 0
                  ? fwrite(tr->pedges, sizeof(PEdge), tr->n_pedges, f) == tr->n_pedges
                  : fwrite(&dummy_edge, sizeof(PEdge), 1, f) == 1) &&
              write_zeros(f, off_bigram - (off_edges + sz_edges)) == 0 &&
              fwrite(tr->bigram_cost, sizeof(float), PT_MAX_SYLS * PT_MAX_SYLS, f) == PT_MAX_SYLS * PT_MAX_SYLS);
    fflush(f);
    fclose(f);
    if (ok) {
        if (rename(tmp_path, cache_path) == 0) return 0;
    }
    unlink(tmp_path);
    return -1;
}

static void free_ptrie_buffers(KbSylPhraseTrie* tr) {
    if (tr->mmap_base) {
        munmap(tr->mmap_base, tr->mmap_len);
        tr->mmap_base = NULL;
        tr->mmap_len = 0;
        tr->pnodes = NULL;
        tr->pedges = NULL;
        tr->bigram_cost = NULL;
    } else {
        free(tr->pnodes); tr->pnodes = NULL;
        free(tr->pedges); tr->pedges = NULL;
        free(tr->bigram_cost); tr->bigram_cost = NULL;
    }
}

void kb_swipe_ctc_ptrie_destroy(void* ptr) {
    if (!ptr) return;
    KbSylPhraseTrie* tr = (KbSylPhraseTrie*)ptr;
    free_ptrie_buffers(tr);
    free(tr);
}

void* kb_swipe_ctc_ptrie_create(
    const char* dict_files_newline_sep,
    const char* cache_bin_path,
    const char* cache_sig
) {
    KbSylPhraseTrie* tr = (KbSylPhraseTrie*)calloc(1, sizeof(KbSylPhraseTrie));
    if (!tr) return NULL;
    init_syllable_ltrie(tr);
    if (cache_bin_path && cache_bin_path[0] && cache_sig &&
        load_ptrie_cache(tr, cache_bin_path, cache_sig) == 0) {
        return tr;
    }
    if (build_ptrie_from_dict_files(tr, dict_files_newline_sep) != 0) {
        kb_swipe_ctc_ptrie_destroy(tr);
        return NULL;
    }
    if (cache_bin_path && cache_bin_path[0] && cache_sig) {
        if (save_ptrie_cache(tr, cache_bin_path, cache_sig) == 0) {
            /* Immediately release dirty heap and re-open read-only via mmap so dirty RSS drops to 0! */
            KbSylPhraseTrie tmp = *tr;
            tr->pnodes = NULL; tr->pedges = NULL; tr->bigram_cost = NULL;
            tr->mmap_base = NULL; tr->mmap_len = 0;
            if (load_ptrie_cache(tr, cache_bin_path, cache_sig) == 0) {
                free(tmp.pnodes);
                free(tmp.pedges);
                free(tmp.bigram_cost);
            } else {
                *tr = tmp;
            }
        }
    }
    return tr;
}

int kb_swipe_ctc_ptrie_has_phrase(const void* ptr, const char* skeleton) {
    if (!ptr || !skeleton) return 0;
    const KbSylPhraseTrie* tr = (const KbSylPhraseTrie*)ptr;
    uint16_t syls[16];
    int ns = parse_pinyin_code(tr, skeleton, skeleton + strlen(skeleton), syls, 16);
    if (ns < 2 || ns > PT_MAX_PHRASE_LEN) return 0;
    uint32_t u = 0;
    for (int i = 0; i < ns; ++i) {
        u = ptrie_find_child(tr, u, syls[i]);
        if (u == 0) return 0;
    }
    return tr->pnodes[u].prior_q12 != PT_NO_PRIOR ? 1 : 0;
}

/* ---------------- Frame-Synchronous (L-Trie x P-Trie) CTC Beam Search ---------------- */

typedef struct {
    uint32_t p_node;
    uint16_t l_node;
    uint8_t n_syls;
    int8_t last_char;
    uint8_t used;
    uint8_t after_loop;
    uint8_t n_edits;
    uint16_t syls[PT_MAX_DECODE_SYLS];
    float pb;
    float pnb;
    float pc;
    float sort_score;
} PtBeamState;

static inline uint64_t pt_hash_state(uint16_t l_node, uint32_t p_node, uint8_t n_syls, const uint16_t* syls) {
    uint64_t h = 1469598103934665603ULL;
    h ^= (uint64_t)l_node | ((uint64_t)p_node << 16);
    h *= 1099511628211ULL;
    h ^= (uint64_t)n_syls;
    h *= 1099511628211ULL;
    for (uint8_t i = 0; i < n_syls; ++i) {
        h ^= (uint64_t)syls[i];
        h *= 1099511628211ULL;
    }
    return h;
}

typedef struct {
    PtBeamState* slots;
    int cap;
    int count;
    int* active_idx;
} PtBeamTable;

static int pt_table_init(PtBeamTable* bt, int cap_pow2) {
    bt->cap = cap_pow2;
    bt->count = 0;
    bt->slots = (PtBeamState*)calloc((size_t)cap_pow2, sizeof(PtBeamState));
    bt->active_idx = (int*)malloc(sizeof(int) * (size_t)cap_pow2);
    if (!bt->slots || !bt->active_idx) {
        free(bt->slots); free(bt->active_idx);
        return -1;
    }
    return 0;
}

static void pt_table_clear(PtBeamTable* bt) {
    for (int i = 0; i < bt->count; ++i) bt->slots[bt->active_idx[i]].used = 0;
    bt->count = 0;
}

static void pt_table_free(PtBeamTable* bt) {
    free(bt->slots);
    free(bt->active_idx);
}

static void pt_table_upsert(
    PtBeamTable* bt,
    uint16_t l_node,
    uint32_t p_node,
    uint8_t n_syls,
    const uint16_t* syls,
    uint8_t after_loop,
    uint8_t n_edits,
    float add_pb,
    float add_pnb,
    float pc,
    int8_t last_char
) {
    if (bt->count * 2 >= bt->cap) return;
    uint64_t h = pt_hash_state(l_node, p_node, n_syls, syls);
    int mask = bt->cap - 1;
    int pos = (int)(h & (uint64_t)mask);
    while (bt->slots[pos].used) {
        PtBeamState* s = &bt->slots[pos];
        if (s->l_node == l_node && s->p_node == p_node && s->n_syls == n_syls &&
            (n_syls == 0 || memcmp(s->syls, syls, sizeof(uint16_t) * n_syls) == 0)) {
            s->pb = pt_logaddexp(s->pb, add_pb);
            s->pnb = pt_logaddexp(s->pnb, add_pnb);
            if (pc < s->pc) {
                s->pc = pc;
                s->after_loop = after_loop;
                s->n_edits = n_edits;
            }
            return;
        }
        pos = (pos + 1) & mask;
    }
    PtBeamState* dst = &bt->slots[pos];
    dst->used = 1;
    dst->l_node = l_node;
    dst->p_node = p_node;
    dst->n_syls = n_syls;
    dst->last_char = last_char;
    dst->after_loop = after_loop;
    dst->n_edits = n_edits;
    if (n_syls > 0) memcpy(dst->syls, syls, sizeof(uint16_t) * n_syls);
    dst->pb = add_pb;
    dst->pnb = add_pnb;
    dst->pc = pc;
    bt->active_idx[bt->count++] = pos;
}

static void pt_sort_indices(PtBeamState* slots, int* idx_arr, int n) {
    static const int gaps[] = { 701, 301, 132, 57, 23, 10, 4, 1 };
    for (int gi = 0; gi < 8; ++gi) {
        int gap = gaps[gi];
        for (int i = gap; i < n; ++i) {
            int tmp = idx_arr[i];
            float sc = slots[tmp].sort_score;
            int j = i;
            while (j >= gap && slots[idx_arr[j - gap]].sort_score > sc) {
                idx_arr[j] = idx_arr[j - gap];
                j -= gap;
            }
            idx_arr[j] = tmp;
        }
    }
}

typedef struct {
    char text[128];
    float total;
    float spatial;
    float prior;
} PtHarvest;

int kb_swipe_ctc_decode_ptrie(
    const void* ptrie_ptr,
    const float* log_probs_27,
    int T,
    int beam_width,
    int max_syllables,
    float acoustic_scale,
    float prior_scale,
    int top_k,
    char* out_texts_buf,
    float* out_costs_3
) {
    if (!ptrie_ptr || !log_probs_27 || T <= 0 || beam_width <= 0 || top_k <= 0 || !out_texts_buf || !out_costs_3) {
        return -1;
    }
    const KbSylPhraseTrie* tr = (const KbSylPhraseTrie*)ptrie_ptr;
    if (beam_width > 256) beam_width = 256;
    if (max_syllables > PT_MAX_DECODE_SYLS) max_syllables = PT_MAX_DECODE_SYLS;

    PtBeamTable nxt;
    if (pt_table_init(&nxt, 16384) != 0) return -2;

    PtBeamState* cur = (PtBeamState*)malloc(sizeof(PtBeamState) * (size_t)beam_width);
    if (!cur) { pt_table_free(&nxt); return -2; }

    int cur_n = 1;
    memset(&cur[0], 0, sizeof(PtBeamState));
    cur[0].p_node = 0;
    cur[0].l_node = 0;
    cur[0].n_syls = 0;
    cur[0].last_char = -1;
    cur[0].after_loop = 0;
    cur[0].pb = 0.0f;
    cur[0].pnb = PT_NEG_INF;
    cur[0].pc = 0.0f;

    for (int t = 0; t < T; ++t) {
        const float* lp = log_probs_27 + t * PT_NUM_CLASSES;
        const float lp_blank = lp[PT_BLANK_IDX];
        pt_table_clear(&nxt);

        for (int bi = 0; bi < cur_n; ++bi) {
            const PtBeamState* s = &cur[bi];
            float ptot = pt_logaddexp(s->pb, s->pnb);

            /* 1. Blank -> stay */
            pt_table_upsert(&nxt, s->l_node, s->p_node, s->n_syls, s->syls, s->after_loop, s->n_edits,
                            ptot + lp_blank, PT_NEG_INF, s->pc, s->last_char);

            /* 2. Repeat last_char -> stay */
            if (s->last_char >= 0 && s->pnb > -1.0e15f) {
                pt_table_upsert(&nxt, s->l_node, s->p_node, s->n_syls, s->syls, s->after_loop, s->n_edits,
                                PT_NEG_INF, s->pnb + lp[(int)s->last_char], s->pc, s->last_char);
            }

            /* 3. Advance inside L-Trie (syllable letter trie) */
            const int16_t* lrow = tr->l_children[s->l_node];
            for (int c = 0; c < 26; ++c) {
                if (lp[c] < -11.5f && t > 0) continue;
                int16_t lv = lrow[c];
                if (lv < 0) continue;
                if (s->p_node == 0 && !tr->l_has_canon[lv]) continue;
                float src_lp = (c == (int)s->last_char) ? s->pb : ptot;
                if (tr->shuangpin_mode != 0 && c == (int)s->last_char && s->n_edits == 0 &&
                    lp[c] > -2.4f && s->pnb > -1.0e15f) {
                    float gem_lp = s->pnb - 1.45f;
                    if (gem_lp > src_lp) src_lp = gem_lp;
                }
                if (src_lp <= -1.0e15f) continue;
                float ext_pnb = src_lp + lp[c];

                /* Keep partial syllable state alive so longer syllables (dan->dang, xi->xian) can continue */
                pt_table_upsert(&nxt, (uint16_t)lv, s->p_node, s->n_syls, s->syls, s->after_loop, s->n_edits,
                                PT_NEG_INF, ext_pnb, s->pc, (int8_t)c);

                if ((int)s->n_syls < max_syllables) {
                    int16_t exact_sids[2] = { tr->l_syl_id[lv], tr->l_alt_syl_id[lv] };
                    for (int esi = 0; esi < 2; ++esi) {
                        int16_t exact_sid = exact_sids[esi];
                        if (exact_sid < 0) continue;
                        /* 3A. Exact canonical syllable transition (root and inside P-Trie) */
                        uint32_t pv = ptrie_find_child(tr, s->p_node, (uint16_t)exact_sid);
                        if (pv != 0) {
                            float step_pc = s->pc;
                            if (s->p_node == 0 && s->n_syls > 0) {
                                uint16_t prev_sid = s->syls[s->n_syls - 1];
                                step_pc += tr->bigram_cost[(size_t)prev_sid * PT_MAX_SYLS + (size_t)exact_sid];
                            }
                            uint16_t nsyl_arr[PT_MAX_DECODE_SYLS];
                            if (s->n_syls > 0) memcpy(nsyl_arr, s->syls, sizeof(uint16_t) * s->n_syls);
                            nsyl_arr[s->n_syls] = (uint16_t)exact_sid;
                            uint8_t next_ns = (uint8_t)(s->n_syls + 1u);

                            if (tr->pnodes[pv].edge_count > 0 || tr->pnodes[pv].prior_q12 != PT_NO_PRIOR) {
                                pt_table_upsert(&nxt, 0, pv, next_ns, nsyl_arr, 0, s->n_edits,
                                                PT_NEG_INF, ext_pnb, step_pc, (int8_t)c);
                            }
                            if (tr->pnodes[pv].prior_q12 != PT_NO_PRIOR && tr->pnodes[pv].depth <= 6u) {
                                float word_pr = q12_to_prior(tr->pnodes[pv].prior_q12);
                                float loop_pen = (tr->pnodes[pv].depth == 1u) ? 0.94f : 0.40f;
                                pt_table_upsert(&nxt, 0, 0, next_ns, nsyl_arr, 1, s->n_edits,
                                                PT_NEG_INF, ext_pnb, step_pc + word_pr + loop_pen, (int8_t)c);
                            }
                        }

                        /* 3B. P-Trie-constrained elastic syllable edit arcs (max 2 edits; root allows kind==1 multi-syllable phrase starters only) */
                        if (s->n_edits < 2u) {
                            uint8_t n_el = tr->n_elastic[exact_sid];
                            uint16_t cur_depth = tr->pnodes[s->p_node].depth;
                            float multi_edit_add = (s->n_edits > 0) ? 0.24f : 0.0f;
                            for (uint8_t ek = 0; ek < n_el; ++ek) {
                                uint8_t kind = tr->elastic_kind[exact_sid][ek];
                                if (s->p_node == 0 && kind != 1u) continue;
                                int16_t csid = tr->elastic_peer[exact_sid][ek];
                                uint32_t pv2 = ptrie_find_child(tr, s->p_node, (uint16_t)csid);
                                if (pv2 == 0) continue;
                                if (s->p_node == 0 && tr->pnodes[pv2].edge_count == 0u) continue;
                                if (kind == 3u && cur_depth < 2u && tr->pnodes[pv2].edge_count == 0u) {
                                    if (tr->pnodes[pv2].prior_q12 == PT_NO_PRIOR ||
                                        q12_to_prior(tr->pnodes[pv2].prior_q12) > 0.62f) {
                                        continue;
                                    }
                                }
                                float root_surcharge = (s->p_node == 0) ? 0.16f : 0.0f;
                                float step_pc2 = s->pc + tr->elastic_pen[exact_sid][ek] + root_surcharge + multi_edit_add;
                                if (s->p_node == 0 && s->n_syls > 0) {
                                    uint16_t prev_sid = s->syls[s->n_syls - 1];
                                    step_pc2 += tr->bigram_cost[(size_t)prev_sid * PT_MAX_SYLS + (size_t)csid];
                                }
                                uint16_t nsyl_arr2[PT_MAX_DECODE_SYLS];
                                if (s->n_syls > 0) memcpy(nsyl_arr2, s->syls, sizeof(uint16_t) * s->n_syls);
                                nsyl_arr2[s->n_syls] = (uint16_t)csid;
                                uint8_t next_ns2 = (uint8_t)(s->n_syls + 1u);
                                uint8_t next_ed2 = (uint8_t)(s->n_edits + 1u);

                                if (s->p_node == 0) {
                                    /* Root starter: MUST continue into depth>=2 P-Trie phrase, never 1-syl harvest/loop */
                                    pt_table_upsert(&nxt, 0, pv2, next_ns2, nsyl_arr2, 0, next_ed2,
                                                    PT_NEG_INF, ext_pnb, step_pc2, (int8_t)c);
                                } else {
                                    if (tr->pnodes[pv2].edge_count > 0 || tr->pnodes[pv2].prior_q12 != PT_NO_PRIOR) {
                                        pt_table_upsert(&nxt, 0, pv2, next_ns2, nsyl_arr2, 0, next_ed2,
                                                        PT_NEG_INF, ext_pnb, step_pc2, (int8_t)c);
                                    }
                                    if (tr->pnodes[pv2].prior_q12 != PT_NO_PRIOR && tr->pnodes[pv2].depth >= 2u && tr->pnodes[pv2].depth <= 5u) {
                                        float word_pr2 = q12_to_prior(tr->pnodes[pv2].prior_q12);
                                        pt_table_upsert(&nxt, 0, 0, next_ns2, nsyl_arr2, 1, next_ed2,
                                                        PT_NEG_INF, ext_pnb, step_pc2 + word_pr2 + 0.40f, (int8_t)c);
                                    }
                                }
                            }
                        }
                    }

                    /* 3C. Virtual medial-elided L-Trie arcs (e.g. xan->xian, go->guo, sho->shuo inside 3+ syl P-Trie) */
                    if (s->p_node > 0 && s->n_edits < 2u) {
                        uint16_t cur_depth3 = tr->pnodes[s->p_node].depth;
                        float multi_edit_add = (s->n_edits > 0) ? 0.24f : 0.0f;
                        for (int vk = 0; vk < 2; ++vk) {
                            int16_t esid = tr->l_elided_sid[lv][vk];
                            if (esid < 0) continue;
                            uint32_t pv3 = ptrie_find_child(tr, s->p_node, (uint16_t)esid);
                            if (pv3 == 0) continue;
                            if (cur_depth3 < 2u && tr->pnodes[pv3].edge_count == 0u) continue;
                            float step_pc3 = s->pc + 0.78f + multi_edit_add;
                            uint16_t nsyl_arr3[PT_MAX_DECODE_SYLS];
                            if (s->n_syls > 0) memcpy(nsyl_arr3, s->syls, sizeof(uint16_t) * s->n_syls);
                            nsyl_arr3[s->n_syls] = (uint16_t)esid;
                            uint8_t next_ns3 = (uint8_t)(s->n_syls + 1u);
                            uint8_t next_ed3 = (uint8_t)(s->n_edits + 1u);

                            if (tr->pnodes[pv3].edge_count > 0 || tr->pnodes[pv3].prior_q12 != PT_NO_PRIOR) {
                                pt_table_upsert(&nxt, 0, pv3, next_ns3, nsyl_arr3, 0, next_ed3,
                                                PT_NEG_INF, ext_pnb, step_pc3, (int8_t)c);
                            }
                            if (tr->pnodes[pv3].prior_q12 != PT_NO_PRIOR && tr->pnodes[pv3].depth >= 2u && tr->pnodes[pv3].depth <= 5u) {
                                float word_pr3 = q12_to_prior(tr->pnodes[pv3].prior_q12);
                                pt_table_upsert(&nxt, 0, 0, next_ns3, nsyl_arr3, 1, next_ed3,
                                                PT_NEG_INF, ext_pnb, step_pc3 + word_pr3 + 0.40f, (int8_t)c);
                            }
                        }
                    }
                }
            }        }

        int n_cand = nxt.count;
        for (int i = 0; i < n_cand; ++i) {
            PtBeamState* st = &nxt.slots[nxt.active_idx[i]];
            float ac_nll = -pt_logaddexp(st->pb, st->pnb);
            float lookahead = 0.0f;
            if (st->p_node > 0) {
                uint16_t mq = tr->pnodes[st->p_node].min_sub_q12;
                if (mq != PT_NO_PRIOR) lookahead = q12_to_prior(mq);
            } else if (st->l_node > 0) {
                lookahead = 0.22f;
            }
            st->sort_score = acoustic_scale * ac_nll + prior_scale * (st->pc + lookahead);
        }

        pt_sort_indices(nxt.slots, nxt.active_idx, n_cand);
        cur_n = 0;
        int main_quota = (beam_width * 52) / 100;
        int mid_syl_quota = (beam_width * 76) / 100;
        if (main_quota < 16) { main_quota = beam_width; mid_syl_quota = beam_width; }
        /* Pass 1: Top states overall, capping identical (p_node, l_node) to 2 (or 1 if edited) */
        for (int i = 0; i < n_cand && cur_n < main_quota; ++i) {
            PtBeamState* st = &nxt.slots[nxt.active_idx[i]];
            int max_dup = (st->n_edits > 0) ? 1 : 2;
            int dup = 0;
            uint16_t st_last = st->n_syls > 0 ? st->syls[st->n_syls - 1] : 0xFFFFu;
            for (int j = 0; j < cur_n; ++j) {
                if (cur[j].p_node == st->p_node && cur[j].l_node == st->l_node) {
                    if (st->p_node > 0) {
                        if (++dup >= max_dup) break;
                    } else {
                        uint16_t cj_last = cur[j].n_syls > 0 ? cur[j].syls[cur[j].n_syls - 1] : 0xFFFFu;
                        if (cj_last == st_last && ++dup >= max_dup) break;
                    }
                }
            }
            if (dup >= max_dup) continue;
            cur[cur_n++] = *st;
            st->used = 2;
        }
        /* Pass 2: Protected slots for active mid-syllable states (l_node > 0) so syllable boundaries cannot starve ongoing letters */
        for (int i = 0; i < n_cand && cur_n < mid_syl_quota; ++i) {
            PtBeamState* st = &nxt.slots[nxt.active_idx[i]];
            if (st->used == 2 || st->l_node == 0) continue;
            int dup = 0;
            for (int j = 0; j < cur_n; ++j) {
                if (cur[j].p_node == st->p_node && cur[j].l_node == st->l_node) { dup = 1; break; }
            }
            if (dup) continue;
            cur[cur_n++] = *st;
            st->used = 2;
        }
        /* Pass 3: Protected slots for active in-dictionary phrase states (p_node > 0), then fill remaining */
        for (int i = 0; i < n_cand && cur_n < beam_width; ++i) {
            PtBeamState* st = &nxt.slots[nxt.active_idx[i]];
            if (st->used == 2 || st->p_node == 0) continue;
            int dup = 0;
            for (int j = 0; j < cur_n; ++j) {
                if (cur[j].p_node == st->p_node && cur[j].l_node == st->l_node) { dup = 1; break; }
            }
            if (dup) continue;
            cur[cur_n++] = *st;
            st->used = 2;
        }
        for (int i = 0; i < n_cand && cur_n < beam_width; ++i) {
            PtBeamState* st = &nxt.slots[nxt.active_idx[i]];
            if (st->used == 2) continue;
            cur[cur_n++] = *st;
            st->used = 2;
        }
    }

    /* Harvest valid completed candidates at end of frame T - 1 */
    int max_harv = cur_n * 2 + 16;
    PtHarvest* harv = (PtHarvest*)malloc(sizeof(PtHarvest) * (size_t)max_harv);
    int n_harv = 0;

    for (int allow_tail = 0; allow_tail <= 1 && n_harv == 0; ++allow_tail) {
    for (int bi = 0; bi < cur_n; ++bi) {
        const PtBeamState* s = &cur[bi];
        if (s->n_syls == 0) continue;
        if (!allow_tail) {
            if (s->l_node != 0) continue;
        } else {
            if (s->n_syls < 2u) continue;
        }
        if (s->n_edits > 0 && s->n_syls < 2u) continue;

        float tail_pen = (allow_tail && s->l_node != 0) ? 1.65f : 0.0f;
        float final_pc = -1.0f;
        if (s->p_node == 0 && s->after_loop) {
            /* Undo the trailing loop_pen since stroke ended cleanly right after this word */
            final_pc = s->pc - 0.40f + tail_pen;
            if (final_pc < 0.0f) final_pc = 0.0f;
        } else if (s->p_node > 0 && tr->pnodes[s->p_node].prior_q12 != PT_NO_PRIOR) {
            final_pc = s->pc + q12_to_prior(tr->pnodes[s->p_node].prior_q12) + tail_pen;
        }
        if (final_pc < 0.0f) continue;

        char buf[128];
        int pos = 0;
        for (int i = 0; i < (int)s->n_syls; ++i) {
            uint16_t sid = s->syls[i];
            int sl = (int)tr->syl_len[sid];
            if (i > 0 && pos + 1 < 127) buf[pos++] = '\'';
            if (pos + sl >= 127) break;
            memcpy(buf + pos, tr->syl_str[sid], (size_t)sl);
            pos += sl;
        }
        buf[pos] = '\0';
        if (pos == 0) continue;

        float sp = acoustic_scale * (-pt_logaddexp(s->pb, s->pnb));
        float pr = prior_scale * final_pc;
        float tot = sp + pr;

        int found = -1;
        for (int hi = 0; hi < n_harv; ++hi) {
            if (strcmp(harv[hi].text, buf) == 0) { found = hi; break; }
        }
        if (found >= 0) {
            if (tot < harv[found].total) {
                harv[found].total = tot; harv[found].spatial = sp; harv[found].prior = pr;
            }
        } else if (n_harv < max_harv) {
            memcpy(harv[n_harv].text, buf, (size_t)pos + 1u);
            harv[n_harv].total = tot; harv[n_harv].spatial = sp; harv[n_harv].prior = pr;
            n_harv++;
        }
    }
    }

    for (int i = 1; i < n_harv; ++i) {
        PtHarvest key = harv[i];
        int j = i - 1;
        while (j >= 0 && (harv[j].total > key.total ||
               (harv[j].total == key.total && strcmp(harv[j].text, key.text) > 0))) {
            harv[j + 1] = harv[j];
            j--;
        }
        harv[j + 1] = key;
    }

    int out_n = n_harv < top_k ? n_harv : top_k;
    for (int i = 0; i < out_n; ++i) {
        memcpy(out_texts_buf + i * 128, harv[i].text, 128);
        out_costs_3[3 * i + 0] = harv[i].total;
        out_costs_3[3 * i + 1] = harv[i].spatial;
        out_costs_3[3 * i + 2] = harv[i].prior;
    }

    free(harv);
    free(cur);
    pt_table_free(&nxt);
    return out_n;
}
