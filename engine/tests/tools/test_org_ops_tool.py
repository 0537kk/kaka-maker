"""Unit tests for the institutional org_ops toolset."""

from __future__ import annotations

import io
import json
import urllib.parse
from unittest.mock import MagicMock, patch

import pytest

from tools import org_ops_tool as org
from tools.registry import invalidate_check_fn_cache, registry


@pytest.fixture(autouse=True)
def _clear_check_cache():
    invalidate_check_fn_cache()
    yield
    invalidate_check_fn_cache()


def _runtime(role: str = "STUDENT", **extra):
    data = {
        "token": "test-token",
        "backendUrl": "https://api.example.test",
        "role": role,
        "orgId": 1,
        "userId": 42,
        "login": "demo",
        "displayName": "Demo",
    }
    data.update(extra)
    return data


class TestWhitelist:
    def test_allows_known_paths(self):
        assert org._assert_whitelisted("GET", "/api/org/published-works") is None
        assert org._assert_whitelisted("POST", "/api/org/published-works/195/like") is None
        assert org._assert_whitelisted("GET", "/api/org/course-library/distill-settings") is None
        assert org._assert_whitelisted("POST", "/api/org/course-library/distill-import") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/12/distill-content") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/12/lesson-plan") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/12/slides") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/12/outcomes") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/12") is None
        assert org._assert_whitelisted("POST", "/api/org/course-library/32/lessons") is None
        assert org._assert_whitelisted("GET", "/api/org/course-library/32/delete-impact") is None
        assert org._assert_whitelisted("PUT", "/api/org/course-library/lessons/99") is None
        assert org._assert_whitelisted("DELETE", "/api/org/course-library/lessons/99") is None
        assert org._assert_whitelisted("GET", "/api/org/course-library/lessons/99/delete-impact") is None
        assert org._assert_whitelisted("GET", "/api/student/cloud-storage") is None
        assert org._assert_whitelisted("POST", "/api/student/projects/12/publish") is None
        assert org._assert_whitelisted("PUT", "/api/student/published-works/12/cover") is None
        assert (
            org._assert_whitelisted(
                "PUT",
                "/api/student/projects/3/site-files/content",
                query={"relativePath": "index.html"},
            )
            is None
        )
        assert (
            org._assert_whitelisted(
                "GET",
                "/api/public/works/195/files/%E7%94%B5%E4%BD%8D%E5%99%A8%E6%9B%B2%E7%BA%BF.ino",
            )
            is None
        )

    def test_rejects_unknown_paths(self):
        err = json.loads(org._assert_whitelisted("GET", "/api/admin/secret"))
        assert err["code"] == 400
        assert "不允许" in err["error"]

    def test_rejects_path_traversal_in_pattern(self):
        err = json.loads(
            org._assert_whitelisted("GET", "/api/org/published-works/../users")
        )
        assert err["code"] == 400

    def test_rejects_unknown_query_keys(self):
        err = json.loads(
            org._assert_whitelisted(
                "GET",
                "/api/org/billing/me/usage-overview",
                query={"days": 7, "evil": "1"},
            )
        )
        assert err["code"] == 400
        assert "evil" in err["unknown"]

    def test_rejects_zero_or_negative_ids_in_path(self):
        err = json.loads(org._assert_whitelisted("GET", "/api/org/published-works/0"))
        assert err["code"] == 400


class TestRoleGating:
    def test_member_check_requires_runtime(self, tmp_path, monkeypatch):
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(tmp_path / "missing.json"))
        assert org._check_member() is False

    def test_student_sees_member_not_teacher_tools(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        assert org._check_member() is True
        assert org._check_teacher_plus() is False

    def test_teacher_sees_teacher_tools(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        assert org._check_member() is True
        assert org._check_teacher_plus() is True

    def test_handler_blocks_student_from_list_users(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(org._handle_list_users({}))
        assert result["code"] == 403


class TestParamValidation:
    def test_invalid_work_id(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(org._handle_get_published_work({"work_id": "abc"}))
        assert result["code"] == 400

    def test_rejects_relative_path_traversal(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_get_work_file_source(
                {"work_id": 195, "relative_path": "../secret.ino"}
            )
        )
        assert result["code"] == 400

    def test_encodes_chinese_file_path(self):
        encoded = org._encode_file_path("电位器曲线.ino")
        assert "%" in encoded
        assert "电位器" not in encoded


class TestBackendRequest:
    def test_success_json(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = b'{"id":195,"title":"demo"}'
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(org._handle_get_published_work({"work_id": 195}))

        assert result["success"] is True
        assert result["data"]["id"] == 195
        req = opener.call_args[0][0]
        assert req.full_url.endswith("/api/org/published-works/195")
        assert req.get_header("Authorization") == "Bearer test-token"

    def test_http_error_shaped(self, tmp_path, monkeypatch):
        import urllib.error

        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        err = urllib.error.HTTPError(
            url="https://api.example.test/x",
            code=403,
            msg="Forbidden",
            hdrs=None,
            fp=io.BytesIO('{"message":"无权访问"}'.encode("utf-8")),
        )
        with patch("urllib.request.urlopen", side_effect=err):
            result = json.loads(org._handle_list_published_works({}))

        assert result["code"] == 403
        assert "无权" in result["error"]

    def test_never_calls_non_whitelisted_url(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        with patch("urllib.request.urlopen") as opener:
            result = json.loads(
                org._backend_request("GET", "/api/evil/delete-everything")
            )
        assert result["code"] == 400
        opener.assert_not_called()


class TestAccountOps:
    def test_create_student_allows_shared_pin_123456(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = b'{"id":99,"login":"s001","role":"STUDENT"}'
        mock_resp = MagicMock()
        mock_resp.status = 201
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_create_user(
                    {
                        "login": "s001",
                        "display_name": "小明",
                        "password": "123456",
                        "role": "STUDENT",
                    }
                )
            )

        assert result["success"] is True
        body = json.loads(opener.call_args[0][0].data.decode("utf-8"))
        assert body["password"] == "123456"

    def test_create_student_rejects_all_same_pin(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_create_user(
                {
                    "login": "s001",
                    "display_name": "小明",
                    "password": "111111",
                    "role": "STUDENT",
                }
            )
        )
        assert result["code"] == 400
        assert "简单" in result["error"] or "6 位" in result["error"]

    def test_create_student_posts_body(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = b'{"id":99,"login":"s001","role":"STUDENT"}'
        mock_resp = MagicMock()
        mock_resp.status = 201
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_create_user(
                    {
                        "login": "s001",
                        "display_name": "小明",
                        "password": "258369",
                        "role": "STUDENT",
                        "billing_package_id": 3,
                    }
                )
            )

        assert result["success"] is True
        assert result["data"]["id"] == 99
        req = opener.call_args[0][0]
        assert req.get_method() == "POST"
        assert req.full_url.endswith("/api/org/users")
        body = json.loads(req.data.decode("utf-8"))
        assert body == {
            "login": "s001",
            "displayName": "小明",
            "password": "258369",
            "role": "STUDENT",
            "billingPackageId": 3,
        }

    def test_student_cannot_create_user(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_create_user(
                {
                    "login": "s001",
                    "display_name": "小明",
                    "password": "258369",
                }
            )
        )
        assert result["code"] == 403

    def test_batch_import_requires_password(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_batch_import_students(
                {
                    "items": [{"login": "s001", "display_name": "小明"}],
                }
            )
        )
        assert result["code"] == 400

    def test_add_class_members_validates_ids(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_add_class_members({"class_id": 1, "user_ids": [0]})
        )
        assert result["code"] == 400

    def test_create_class_posts_body(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = '{"id":7,"name":"一班"}'.encode("utf-8")
        mock_resp = MagicMock()
        mock_resp.status = 201
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_create_class(
                    {
                        "name": "一班",
                        "teacher_user_id": 12,
                        "usage_mode": "ALWAYS",
                        "series_id": 3,
                    }
                )
            )

        assert result["success"] is True
        req = opener.call_args[0][0]
        assert req.get_method() == "POST"
        assert req.full_url.endswith("/api/org/classes")
        body = json.loads(req.data.decode("utf-8"))
        assert body == {
            "name": "一班",
            "usageMode": "ALWAYS",
            "teacherUserId": 12,
            "seriesId": 3,
        }

    def test_create_class_rejects_bad_usage_mode(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_create_class(
                {"name": "一班", "teacher_user_id": 1, "usage_mode": "NOPE"}
            )
        )
        assert result["code"] == 400

    def test_create_billing_package_posts_body(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = '{"id":5,"name":"标准"}'.encode("utf-8")
        mock_resp = MagicMock()
        mock_resp.status = 201
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_create_billing_package(
                    {
                        "name": "标准",
                        "monthly_credit_allowance": 1000,
                        "allow_image": True,
                        "allow_video": False,
                    }
                )
            )

        assert result["success"] is True
        body = json.loads(opener.call_args[0][0].data.decode("utf-8"))
        assert body["name"] == "标准"
        assert body["monthlyCreditAllowance"] == 1000
        assert body["allowImage"] is True
        assert body["allowVideo"] is False

    def test_create_billing_package_rejects_zero_allowance(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_create_billing_package(
                {"name": "空", "monthly_credit_allowance": 0}
            )
        )
        assert result["code"] == 400

    def test_nominate_hackathon_posts_body(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = b'{"id":11,"status":"PENDING"}'
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_nominate_hackathon_work({"published_work_id": 195})
            )

        assert result["success"] is True
        req = opener.call_args[0][0]
        assert req.get_method() == "POST"
        assert req.full_url.endswith("/api/org/hackathon/submissions")
        assert json.loads(req.data.decode("utf-8")) == {"publishedWorkId": 195}

    def test_student_cannot_nominate_hackathon(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_nominate_hackathon_work({"published_work_id": 195})
        )
        assert result["code"] == 403


class TestDestructiveConfirm:
    def test_unpublish_requires_confirm(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(org._handle_unpublish_my_work({"work_id": 10}))
        assert result["code"] == 400
        assert result.get("needs_confirm") is True

    def test_unpublish_rejects_mismatched_confirm_id(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_unpublish_my_work(
                {"work_id": 10, "confirm": True, "confirm_id": 99}
            )
        )
        assert result["code"] == 400
        assert "不一致" in result["error"]

    def test_unpublish_with_confirm_calls_backend(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            if req.get_method() == "GET":
                mock_resp.status = 200
                mock_resp.read.return_value = b'[{"id":10,"title":"mine"}]'
            else:
                mock_resp.status = 200
                mock_resp.read.return_value = b'{"id":10,"status":"UNPUBLISHED"}'
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen) as opener:
            result = json.loads(
                org._handle_unpublish_my_work(
                    {"work_id": 10, "confirm": True, "confirm_id": 10}
                )
            )
        assert result["success"] is True
        methods = [c[0][0].get_method() for c in opener.call_args_list]
        assert "GET" in methods
        assert "DELETE" in methods

    def test_update_rejects_other_authors_work(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            mock_resp.status = 200
            url = req.full_url
            if url.endswith("/api/student/published-works"):
                mock_resp.read.return_value = b'[{"id":1,"title":"mine"}]'
            elif "/api/org/published-works/99" in url:
                mock_resp.read.return_value = json.dumps(
                    {
                        "id": 99,
                        "userId": 7,
                        "authorDisplayName": "小明",
                        "title": "theirs",
                    },
                    ensure_ascii=False,
                ).encode("utf-8")
            else:
                raise AssertionError(f"unexpected url {url}")
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen) as opener:
            err = json.loads(
                org._handle_update_my_work({"work_id": 99, "title": "hacked"})
            )
        assert err["code"] == 403
        assert "自己的作品" in err["error"]
        assert "小明" in err["error"]
        assert all(c[0][0].get_method() == "GET" for c in opener.call_args_list)

    def test_upload_cover_rejects_other_authors_work(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("STUDENT")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        cover = tmp_path / "c.png"
        from PIL import Image

        Image.new("RGB", (8, 8), (1, 2, 3)).save(cover)
        monkeypatch.setattr(
            org,
            "_assert_own_published_work",
            lambda _wid: json.dumps(
                {"error": "只能修改自己的作品，不能修改其他作者的作品", "code": 403},
                ensure_ascii=False,
            ),
        )
        with patch("urllib.request.urlopen") as opener:
            err = json.loads(
                org._handle_upload_my_work_cover(
                    {"work_id": 99, "cover_file_path": str(cover)}
                )
            )
        assert err["code"] == 403
        opener.assert_not_called()

    def test_disable_user_requires_confirm(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_set_user_enabled({"user_id": 3, "enabled": False})
        )
        assert result["code"] == 400
        assert result.get("needs_confirm") is True

    def test_enable_user_skips_confirm(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = b'{"id":3,"enabled":true}'
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False
        with patch("urllib.request.urlopen", return_value=mock_resp):
            result = json.loads(
                org._handle_set_user_enabled({"user_id": 3, "enabled": True})
            )
        assert result["success"] is True

    def test_archive_class_checks_name(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("ORG_ADMIN")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        get_payload = '{"id":7,"name":"一班"}'.encode("utf-8")

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            if req.get_method() == "GET":
                mock_resp.status = 200
                mock_resp.read.return_value = get_payload
            else:
                mock_resp.status = 204
                mock_resp.read.return_value = b""
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            bad = json.loads(
                org._handle_archive_class(
                    {
                        "class_id": 7,
                        "confirm": True,
                        "confirm_id": 7,
                        "confirm_name": "二班",
                    }
                )
            )
            assert bad["code"] == 400
            assert "不一致" in bad["error"]

            ok = json.loads(
                org._handle_archive_class(
                    {
                        "class_id": 7,
                        "confirm": True,
                        "confirm_id": 7,
                        "confirm_name": "一班",
                    }
                )
            )
            assert ok["success"] is True

    def test_purge_path_not_whitelisted(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        err = json.loads(
            org._assert_whitelisted("DELETE", "/api/student/published-works/1/purge")
        )
        assert err["code"] == 400


class TestRegistration:
    def test_tools_registered_under_split_toolsets(self):
        read_names = set(registry.get_tool_names_for_toolset("org_ops_read"))
        write_names = set(registry.get_tool_names_for_toolset("org_ops_write"))
        for expected in (
            "org_list_published_works",
            "org_get_published_work",
            "org_get_work_file_source",
            "org_list_users",
            "org_list_billing_packages",
            "org_list_hackathon_works",
            "org_list_course_series",
            "org_get_cloud_storage",
            "org_list_cloud_projects",
            "org_get_cloud_project",
            "org_list_cloud_project_files",
            "org_list_cloud_sync_versions",
        ):
            assert expected in read_names
            assert expected not in write_names
        for expected in (
            "org_toggle_work_like",
            "org_republish_my_work",
            "org_unpublish_my_work",
            "org_create_user",
            "org_batch_import_students",
            "org_create_billing_package",
            "org_assign_user_billing_package",
            "org_add_class_members",
            "org_create_class",
            "org_update_class",
            "org_archive_class",
            "org_nominate_hackathon_work",
            "org_create_cloud_project",
            "org_upload_cloud_project_content",
            "org_delete_cloud_sync_version",
            "org_publish_cloud_project",
            "org_upload_my_work_cover",
        ):
            assert expected in write_names
            assert expected not in read_names
        assert "org_purge_my_work" not in (read_names | write_names)
        assert "org_delete_billing_package" not in (read_names | write_names)

    def test_toolset_definition_matches_registry(self):
        from toolsets import TOOLSETS

        for key in ("org_ops_read", "org_ops_write"):
            defined = set(TOOLSETS[key]["tools"])
            registered = set(registry.get_tool_names_for_toolset(key))
            assert defined == registered
        assert "org_ops" not in TOOLSETS


class TestUserApprovalGate:
    def test_gate_skips_approval_outside_gateway(self, monkeypatch):
        monkeypatch.delenv("HERMES_GATEWAY_SESSION", raising=False)
        monkeypatch.delenv("HERMES_CRON_SESSION", raising=False)
        assert org._require_user_approval("x", "summary", "org_ops:x") is None

    def test_gate_denies_when_user_rejects(self, monkeypatch):
        monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
        monkeypatch.setattr(
            "tools.approval._is_gateway_approval_context", lambda: True
        )

        def _deny(*_a, **_k):
            return "deny"

        monkeypatch.setattr("tools.approval.request_user_approval", _deny)
        err = json.loads(org._require_user_approval("下架作品", "s", "org_ops:x"))
        assert err["code"] == 403
        assert err["approved"] is False
        assert "拒绝" in err["error"]

    def test_unpublish_blocked_on_approval_deny(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
        monkeypatch.setattr(
            "tools.approval._is_gateway_approval_context", lambda: True
        )
        monkeypatch.setattr(
            "tools.approval.request_user_approval", lambda *_a, **_k: "deny"
        )
        monkeypatch.setattr(org, "_assert_own_published_work", lambda _wid: None)
        called = {"n": 0}

        def _boom(*_a, **_k):
            called["n"] += 1
            raise AssertionError("backend must not be called")

        monkeypatch.setattr(org, "_backend_request", _boom)
        err = json.loads(
            org._handle_unpublish_my_work(
                {"work_id": 9, "confirm": True, "confirm_id": 9}
            )
        )
        assert err["code"] == 403
        assert called["n"] == 0


class TestCloudOps:
    def test_upload_rejects_oversized_content(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        # Avoid allocating 100MB+ of real bytes — stub the limit for the unit test.
        monkeypatch.setattr(org, "_MAX_CLOUD_UPLOAD_BYTES", 64)
        err = json.loads(
            org._handle_upload_cloud_project_content(
                {"project_id": 1, "content": "x" * 65}
            )
        )
        assert err["code"] == 400
        assert "100MB" in err["error"] or "MB" in err["error"]

    def test_upload_from_local_file_path(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        html = tmp_path / "hello.html"
        html.write_text("<h1>hi</h1>", encoding="utf-8")

        payload = b'{"id":3,"uploadStatus":"UPLOADED"}'
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_upload_cloud_project_content(
                    {
                        "project_id": 3,
                        "file_path": str(html),
                        "mime_type": "text/html; charset=utf-8",
                    }
                )
            )

        assert result["success"] is True
        req = opener.call_args[0][0]
        assert req.get_method() == "PUT"
        assert "/api/student/projects/3/content" in req.full_url
        assert req.data == b"<h1>hi</h1>"

    def test_upload_content_passes_remark_query(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        html = tmp_path / "hello.html"
        html.write_text("<h1>hi</h1>", encoding="utf-8")

        payload = b'{"id":3,"uploadStatus":"UPLOADED"}'
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_upload_cloud_project_content(
                    {
                        "project_id": 3,
                        "file_path": str(html),
                        "remark": "交作业前",
                    }
                )
            )

        assert result["success"] is True
        url = opener.call_args[0][0].full_url
        assert "remark=" in url
        assert urllib.parse.unquote(url.split("remark=", 1)[1]) == "交作业前"

    def test_list_cloud_sync_versions(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        payload = b'[{"revision":2,"remark":"v2","byteSize":10}]'
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = payload
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(org._handle_list_cloud_sync_versions({"project_id": 9}))

        assert result["success"] is True
        assert result["data"][0]["revision"] == 2
        req = opener.call_args[0][0]
        assert req.get_method() == "GET"
        assert req.full_url.endswith("/api/student/projects/9/sync-versions")

    def test_delete_cloud_sync_version_requires_confirm(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(
            org._handle_delete_cloud_sync_version({"project_id": 9, "revision": 2})
        )
        assert result["code"] == 400
        assert result.get("needs_confirm") is True

    def test_publish_cloud_project_posts(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        publish_payload = b'{"id":55,"title":"Demo","scope":"ORG","coverUrl":null}'
        cover_payload = b'{"id":55,"title":"Demo","scope":"ORG","coverUrl":"https://cdn/c.png"}'
        responses = [
            MagicMock(**{"status": 200, "read.return_value": publish_payload}),
            MagicMock(**{"status": 200, "read.return_value": cover_payload}),
        ]
        for mock_resp in responses:
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", side_effect=responses) as opener:
            result = json.loads(
                org._handle_publish_cloud_project(
                    {
                        "project_id": 7,
                        "title": "Demo",
                        "description": "hi",
                    }
                )
            )

        assert result["success"] is True
        assert result.get("coverSource") == "generated"
        assert result["data"].get("coverUrl")
        assert opener.call_count == 2
        req0 = opener.call_args_list[0][0][0]
        assert req0.get_method() == "POST"
        assert "/api/student/projects/7/publish" in req0.full_url
        body = json.loads(req0.data.decode("utf-8"))
        assert body["title"] == "Demo"
        assert body["scope"] == "ORG"
        req1 = opener.call_args_list[1][0][0]
        assert req1.get_method() == "PUT"
        assert "/api/student/published-works/55/cover" in req1.full_url

    def test_publish_cloud_project_uses_series_cover(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        from PIL import Image

        cover_png = tmp_path / "series-cover.png"
        Image.new("RGB", (32, 24), (200, 100, 50)).save(cover_png)
        cover_bytes = cover_png.read_bytes()

        series_payload = json.dumps(
            {"id": 32, "title": "Pack", "coverImageUrl": "https://cdn/series-cover.png"}
        ).encode("utf-8")
        publish_payload = b'{"id":55,"title":"Demo","scope":"ORG","coverUrl":null}'
        work_cover_payload = b'{"id":55,"title":"Demo","scope":"ORG","coverUrl":"https://cdn/work.png"}'

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            mock_resp.status = 200
            url = getattr(req, "full_url", "") or ""
            method = req.get_method()
            headers = MagicMock()
            headers.get_content_type.return_value = "image/png"
            headers.get.return_value = "image/png"
            mock_resp.headers = headers
            if method == "GET" and "/api/org/course-series/32" in url:
                mock_resp.read.return_value = series_payload
            elif method == "GET" and "series-cover.png" in url:
                mock_resp.read.return_value = cover_bytes
            elif method == "POST" and "/publish" in url:
                mock_resp.read.return_value = publish_payload
            elif method == "PUT" and "/cover" in url:
                mock_resp.read.return_value = work_cover_payload
            else:
                raise AssertionError(f"unexpected request {method} {url}")
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen) as opener:
            result = json.loads(
                org._handle_publish_cloud_project(
                    {
                        "project_id": 7,
                        "title": "Demo",
                        "series_id": 32,
                    }
                )
            )

        assert result["success"] is True
        assert result.get("coverSource") == "series_cover:32"
        assert opener.call_count == 4

    def test_discover_sibling_cover(self, tmp_path):
        html = tmp_path / "hello.html"
        html.write_text("<h1>x</h1>", encoding="utf-8")
        cover = tmp_path / "hello-cover.png"
        # Minimal valid-ish PNG via Pillow
        from PIL import Image

        Image.new("RGB", (8, 8), (1, 2, 3)).save(cover)
        found = org._discover_sibling_cover(html)
        assert found == cover.resolve()

    def test_upload_my_work_cover(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime()), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        cover = tmp_path / "c.png"
        from PIL import Image

        Image.new("RGB", (16, 16), (10, 20, 30)).save(cover)

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            mock_resp.status = 200
            if req.get_method() == "GET":
                mock_resp.read.return_value = b'[{"id":9,"title":"mine"}]'
            else:
                mock_resp.read.return_value = b'{"id":9,"coverUrl":"https://cdn/x.png"}'
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen) as opener:
            result = json.loads(
                org._handle_upload_my_work_cover(
                    {"work_id": 9, "cover_file_path": str(cover)}
                )
            )
        assert result["success"] is True
        put_calls = [c[0][0] for c in opener.call_args_list if c[0][0].get_method() == "PUT"]
        assert len(put_calls) == 1
        req = put_calls[0]
        assert "/api/student/published-works/9/cover" in req.full_url
        assert req.headers.get("Content-type") == "image/png" or req.get_header("Content-type") == "image/png"


class TestCourseLessonTools:
    def test_create_course_lesson_posts(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        series_payload = json.dumps(
            {"id": 32, "lessons": [{"id": 1, "sortOrder": 1}, {"id": 2, "sortOrder": 2}]}
        ).encode("utf-8")
        create_payload = json.dumps(
            {"id": 77, "title": "lesson-3", "sortOrder": 3}, ensure_ascii=True
        ).encode("utf-8")

        def fake_urlopen(req, timeout=30):
            mock_resp = MagicMock()
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            mock_resp.status = 200
            url = getattr(req, "full_url", "") or ""
            if req.get_method() == "GET" and "/course-series/32" in url:
                mock_resp.read.return_value = series_payload
            elif req.get_method() == "POST" and url.endswith("/lessons"):
                mock_resp.status = 201
                mock_resp.read.return_value = create_payload
            else:
                raise AssertionError(f"unexpected {req.get_method()} {url}")
            return mock_resp

        with patch("urllib.request.urlopen", side_effect=fake_urlopen) as opener:
            result = json.loads(
                org._handle_create_course_lesson(
                    {
                        "series_id": 32,
                        "title": "lesson-3",
                        "suggested_minutes": 90,
                    }
                )
            )

        assert result["success"] is True
        assert result["data"]["id"] == 77
        post_calls = [c[0][0] for c in opener.call_args_list if c[0][0].get_method() == "POST"]
        assert len(post_calls) == 1
        body = json.loads(post_calls[0].data.decode("utf-8"))
        assert body["title"] == "lesson-3"
        assert body["sortOrder"] == 3
        assert body["suggestedMinutes"] == 90
        assert body["status"] == "DRAFT"

    def test_update_course_lesson_plan_passes_lesson_id(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))

        mock_resp = MagicMock()
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False
        mock_resp.status = 200
        mock_resp.read.return_value = b'{"id":32}'

        with patch("urllib.request.urlopen", return_value=mock_resp) as opener:
            result = json.loads(
                org._handle_update_course_lesson_plan(
                    {
                        "series_id": 32,
                        "lesson_id": 77,
                        "lesson_plan_markdown": "# plan",
                        "lesson_title": "lesson-3",
                    }
                )
            )

        assert result["success"] is True
        req = opener.call_args[0][0]
        assert req.get_method() == "PUT"
        assert "/api/org/course-library/32/lesson-plan" in req.full_url
        body = json.loads(req.data.decode("utf-8"))
        assert body["lessonId"] == 77
        assert body["lessonPlanMarkdown"] == "# plan"
        assert body["lessonTitle"] == "lesson-3"

    def test_delete_course_lesson_requires_confirm(self, tmp_path, monkeypatch):
        path = tmp_path / "vibe-org-runtime.json"
        path.write_text(json.dumps(_runtime("TEACHER")), encoding="utf-8")
        monkeypatch.setenv("VIBE_ORG_RUNTIME_FILE", str(path))
        result = json.loads(org._handle_delete_course_lesson({"lesson_id": 77}))
        assert result["code"] == 400
        assert result.get("needs_confirm") is True
