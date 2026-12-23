// Our own Json extractor. It works like the axum one, but a bad request body
// becomes { "error": "..." } like every other error in this service.

use axum::extract::rejection::JsonRejection;
use axum::extract::FromRequest;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::errors::ApiError;

#[derive(FromRequest)]
#[from_request(via(axum::Json), rejection(ApiError))]
pub struct Json<T>(pub T);

// So handlers can also return Json(...) as before
impl<T: Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

impl From<JsonRejection> for ApiError {
    fn from(_rejection: JsonRejection) -> ApiError {
        ApiError::bad_request("invalid request body")
    }
}
